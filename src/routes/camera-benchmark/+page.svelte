<script lang="ts">
    import { onMount, tick } from 'svelte';
    import { WebRtcStreamClient } from '$lib/services/webRtcStreamClient';
    import { VideoStreamClient } from '$lib/services/videoStreamService';
    import { getApiBaseUrl } from '$lib/services/roverApi';
    import { drawPattern, readPattern, summarizeRun, opticalEpochLatency } from '$lib/services/opticalLatency';

    let base=$state(getApiBaseUrl()), camera=$state('science'), duration=$state(15), includeHd=$state(true), includeLow=$state(false), includeGst=$state(false), pixelFormat=$state('MJPG');
    let busy=$state(false), status=$state('Point the camera straight at the green-corner reference below. Keep all four corners in view.'), results=$state<any[]>([]);
    let active=$state('none'), raw:any[]=[], summaries=$derived(results.map(summarizeRun));
    let pattern:HTMLCanvasElement, scan:HTMLCanvasElement, screen:HTMLCanvasElement, video:HTMLVideoElement, image:HTMLImageElement;
    let animation=0, counter=0, controller:AbortController|null=null, release:()=>void=()=>{};
    let observation:(source:any,time:number)=>void=()=>{};
    let cameraOwned=false;
    let observationEpoch=0;
    let previewing=$state(false), previewError=$state('');
    let referenceStatus=$state('Reference not checked'),previewScanAt=0,previewBackend=$state('');

    async function preview(){
        if(busy)return;
        try{
            previewError='';
            const current=await request('status');
            if(!current.camera?.active){
                const body=new FormData();
                for(const[key,value]of Object.entries({width:640,height:480,fps:30,pixel_format:'MJPG',capture_backend:includeGst?'gstreamer':'v4l2'}))body.append(key,String(value));
                const started=await request('start',{method:'POST',body});cameraOwned=true;
                previewBackend=started.camera?.capture_backend||'v4l2';
            }else previewBackend=current.camera.capture_backend||'v4l2';
            active='mjpeg';previewing=true;await tick();
            image.crossOrigin='anonymous';
            image.onerror=()=>{previewError='Preview failed. Check the browser network error and API URL.';};
            image.src=`${base.replace(/\/+$/,'')}/api/nav/cameras/${encodeURIComponent(camera)}/stream?fps=30&quality=85`;
        }catch(error:any){previewError=error.message;}
    }
    async function hidePreview(){previewing=false;await closeCamera();}

    onMount(()=>{
        const loop=(time:number)=>{
            // Epoch counters work when the physical reference is another
            // browser window on this same laptop. Hold each code for 50 ms to
            // tolerate the camera's exposure and rolling shutter.
            const epoch=Date.now(),id=Math.floor(epoch/10)&65535;
            if(time-counter>=50){counter=time;drawPattern(pattern.getContext('2d')!,id);}
            if(active==='mjpeg' && image?.complete && image.naturalWidth)observation(image,time);
            if(previewing && image?.complete && image.naturalWidth && time-previewScanAt>=100){
                previewScanAt=time;
                const ctx=scan.getContext('2d',{willReadFrequently:true})!;
                try{
                    ctx.drawImage(image,0,0,scan.width,scan.height);
                    const code=readPattern(ctx.getImageData(0,0,scan.width,scan.height));
                    const age=opticalEpochLatency(code,performance.timeOrigin+time);
                    referenceStatus=code===null?'Reference not decoded; improve alignment or focus':age===null?'Reference decoded; source clock/code does not match this laptop':`Reference readable · ${Math.round(age)} ms optical estimate`;
                }catch(error:any){referenceStatus=error.message;}
            }
            animation=requestAnimationFrame(loop);
        };
        animation=requestAnimationFrame(loop);
        return()=>{cancelAnimationFrame(animation);controller?.abort();release();if(cameraOwned)void request('stop',{method:'POST'}).catch(()=>{});};
    });
    async function request(endpoint:string,options:RequestInit={}){
        const response=await fetch(`${base.replace(/\/+$/,'')}/api/nav/cameras/${encodeURIComponent(camera)}/${endpoint}`,{...options,signal:AbortSignal.any([...(controller?[controller.signal]:[]),AbortSignal.timeout(30000)])});
        if(!response.ok)throw new Error(`${endpoint}: HTTP ${response.status} ${(await response.text()).slice(0,150)}`);
        return response.json();
    }
    async function closeCamera(){
        observationEpoch++;
        release(); release=()=>{}; observation=()=>{}; active='none';
        image?.removeAttribute('src');
        if(cameraOwned){
            const response=await fetch(`${base.replace(/\/+$/,'')}/api/nav/cameras/${encodeURIComponent(camera)}/stop`,{method:'POST',signal:AbortSignal.timeout(10000)});
            if(!response.ok&&response.status!==404)throw new Error(`Camera stop HTTP ${response.status}`);
            cameraOwned=false;
        }
    }
    async function run(config:any){
        const record:any={config,samples:[],metrics:null,error:null,startedAt:new Date().toISOString(),measurement:'optical screen reference to browser presentation; display scanout not instrumented; uncertainty includes source and receiving refresh periods'};
        raw.push(record); results=raw.map(item=>({...item,samples:[...item.samples]}));
        status=`Testing ${config.backend} / ${config.mode} / ${config.width}×${config.height}`;
        await closeCamera();
        const body=new FormData();
        for(const[key,value]of Object.entries({width:config.width,height:config.height,fps:config.targetFps,pixel_format:config.pixelFormat||'MJPG',capture_backend:config.backend}))body.append(key,String(value));
        await request('start',{method:'POST',body});cameraOwned=true;
        active=config.mode;await tick();
        const started=performance.now();let lastCounter:number|null=null,lastMedia=-1,callback=0;
        const epoch=++observationEpoch;
        const scanCtx=scan.getContext('2d',{willReadFrequently:true})!;
        observation=(source:any,time:number)=>{
            if(epoch!==observationEpoch)return;
            try{
                scanCtx.drawImage(source,0,0,scan.width,scan.height);
                const decoded=readPattern(scanCtx.getImageData(0,0,scan.width,scan.height));
                let opticalLatencyMs=opticalEpochLatency(decoded,performance.timeOrigin+time);
                // Identical reference frames are repeats, not fresh optical samples.
                if(decoded===lastCounter || opticalLatencyMs!==null && (opticalLatencyMs<0 || opticalLatencyMs>30000))opticalLatencyMs=null;
                if(decoded!==null)lastCounter=decoded;
                record.samples.push({timeMs:time-started,counter:decoded,opticalLatencyMs});
                record.firstFrameMs??=time-started;
            }catch(error:any){record.scanError=error.message;}
        };
        try{
            if(config.mode==='webrtc'){
                const client=new WebRtcStreamClient();
                client.onMetrics(metrics=>{record.metrics={...metrics};});
                client.onError(error=>{record.error=`${error.stage||'media'}: ${error.message}`;});
                release=()=>{if(callback)video.cancelVideoFrameCallback?.(callback);client.disconnect();};
                // Production client, including its adaptive feedback, is measured.
                await client.connect(`${base}/api/nav/cameras/${encodeURIComponent(camera)}/webrtc/offer`,video,config.targetFps);
                const frame=(_time:number,metadata:any)=>{
                    if(metadata.mediaTime!==lastMedia){lastMedia=metadata.mediaTime;observation(video,metadata.expectedDisplayTime);}
                    callback=video.requestVideoFrameCallback(frame);
                };
                if(!video.requestVideoFrameCallback)throw new Error('This browser lacks video presentation callbacks; WebRTC optical benchmark is unavailable');
                callback=video.requestVideoFrameCallback(frame);
            }else if(config.mode==='websocket'){
                const client=new VideoStreamClient({fps:config.targetFps,quality:85,autoReconnect:false});
                client.onMetrics(metrics=>{if(metrics.connected)record.metrics={...metrics};});
                client.onError(error=>{record.error=error.message;});
                // Observe actual post-decode canvas updates without changing the client.
                const ctx=screen.getContext('2d')!,draw=ctx.drawImage.bind(ctx);
                const original=ctx.drawImage;
                const observe=observation;
                ctx.drawImage=((...args:any[])=>{(draw as any)(...args);requestAnimationFrame(time=>observe(screen,time));}) as any;
                release=()=>{client.disconnect();ctx.drawImage=original;};
                const wsBase=base.replace(/\/+$/,'').replace(/^http:/,'ws:').replace(/^https:/,'wss:');
                await client.connectCustom(`${wsBase}/api/nav/cameras/${encodeURIComponent(camera)}/ws?quality=85&fps=${config.targetFps}`,screen);
            }else{
                image.crossOrigin='anonymous';
                image.onerror=()=>{record.error='MJPEG image failed: inspect browser network/local-network/mixed-content permissions';};
                image.src=`${base}/api/nav/cameras/${encodeURIComponent(camera)}/stream?fps=${config.targetFps}&quality=85`;
                release=()=>{image.removeAttribute('src');};
            }
            await new Promise<void>(resolve=>{
                const done=()=>{clearTimeout(timer);controller?.signal.removeEventListener('abort',done);resolve();};
                const timer=setTimeout(done,duration*1000);controller?.signal.addEventListener('abort',done,{once:true});
            });
        }catch(error:any){record.error=error.message;}
        finally{if(!record.samples.length&&!record.error)record.error='No rendered camera frames were observed';record.endedAt=new Date().toISOString();await closeCamera();results=raw.map(item=>({...item,samples:[...item.samples]}));}
    }
    async function start(){
        if(busy)return;
        if(!Number.isFinite(duration)||duration<10||duration>60){status='Choose 10–60 seconds per mode.';return;}
        busy=true;controller=new AbortController();raw=[];results=[];
        try{
            if(previewing){previewing=false;await closeCamera();}
            const before=await request('status');
            if(before.camera?.active)throw new Error('The camera is already active. Stop it in the dashboard before running this exclusive benchmark.');
            const capabilities=await request('resolutions');
            const formats=capabilities.formats||[];
            const sizes=[...(includeLow?[[320,240]]:[]),[640,480],...(includeHd?[[1280,720]]:[])];
            for(const backend of includeGst?['v4l2','gstreamer']:['v4l2'])for(const[width,height]of sizes)for(const mode of ['mjpeg','websocket','webrtc']){
                if(controller.signal.aborted)break;
                const rates=formats.filter((format:any)=>format.fourcc===pixelFormat).flatMap((format:any)=>(format.resolutions||[]).filter((size:any)=>size.width===width&&size.height===height).flatMap((size:any)=>size.frame_rates||[])).filter((rate:number)=>Number.isFinite(rate)&&rate>0&&rate<=30.05);
                const targetFps=Math.round(Math.max(...rates));
                if(!Number.isFinite(targetFps)){const config={backend,mode,width,height,pixelFormat,targetFps:null};raw.push({config,samples:[],error:'Capture format/size not advertised by camera',endedAt:new Date().toISOString()});results=raw.map(item=>({...item,samples:[...item.samples]}));continue;}
                try{await run({backend,mode,width,height,targetFps,jpegQuality:85,pixelFormat});}
                catch(error:any){const record=raw.at(-1);if(record){record.error=error.message;record.endedAt=new Date().toISOString();}results=raw.map(item=>({...item,samples:[...item.samples]}));}
            }
            status=controller.signal.aborted?'Stopped. Completed runs are preserved.':'Benchmark complete. Export raw results; no optical samples means latency is unmeasured.';
        }catch(error:any){status=error.message;}
        finally{controller=null;try{await closeCamera();}catch{}busy=false;}
    }
    function download(){
        const blob=new Blob([JSON.stringify({recordedAt:new Date().toISOString(),browser:navigator.userAgent,origin:location.origin,base,camera,network:'operator-specified point-to-point LAN',summaries,runs:raw},null,2)],{type:'application/json'});
        const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download='rover-camera-benchmark.json';link.click();URL.revokeObjectURL(url);
    }
</script>

<svelte:head><title>Camera latency benchmark</title></svelte:head>
<main class="benchmark-layout max-w-6xl mx-auto p-4 space-y-4">
    <a href="/" class="text-sky-400">Back to rover dashboard</a>
    <h1 class="text-2xl font-semibold">Camera latency benchmark</h1>
    <p>Priority: optical latency, then achieved frame speed, then quality. Point the camera straight at this entire reference. Keep the laptop on this page and prevent other viewers from opening the camera during the run.</p>
    <canvas bind:this={pattern} width="960" height="400" class="w-full bg-white" aria-label="Changing optical latency reference with four green corners"></canvas>
    <p role="status">{status}</p>
    <div class="flex flex-wrap gap-4 items-end">
        <label>API URL <input class="block bg-slate-800 p-2" bind:value={base} disabled={busy}/></label>
        <label>Camera <input class="block bg-slate-800 p-2" bind:value={camera} disabled={busy}/></label>
        <label>Seconds per mode <input class="block bg-slate-800 p-2 w-24" type="number" min="10" max="60" bind:value={duration} disabled={busy}/></label>
        <label>USB capture format <select class="block bg-slate-800 p-2" bind:value={pixelFormat} disabled={busy}><option value="MJPG">MJPEG camera output</option><option value="YUYV">Raw YUYV camera output</option></select></label>
        <label><input type="checkbox" bind:checked={includeLow} disabled={busy}/> Include 240p</label>
        <label><input type="checkbox" bind:checked={includeHd} disabled={busy}/> Include 720p</label>
        <label><input type="checkbox" bind:checked={includeGst} disabled={busy}/> Include GStreamer capture</label>
        <button class="bg-sky-700 px-4 py-2 rounded" onclick={start} disabled={busy}>Benchmark all selected modes</button>
        <button class="bg-red-800 px-4 py-2 rounded" onclick={()=>controller?.abort()} disabled={!busy}>Stop benchmark</button>
        <button class="bg-slate-700 px-4 py-2 rounded" onclick={download} disabled={!results.length}>Export raw results</button>
    </div>
    <aside class="feed-corner" aria-label="Live camera alignment preview">
        <div class="flex justify-between items-center gap-2 p-2"><strong>Live feed</strong><button class="bg-sky-700 px-3 py-1 rounded" disabled={busy} onclick={previewing?hidePreview:preview}>{previewing?'Hide preview':'Show preview'}</button></div>
        <div class="relative w-full aspect-video bg-black">
        <video bind:this={video} autoplay muted playsinline class="w-full h-full object-contain" class:hidden={active!=='webrtc'}></video>
        <canvas bind:this={screen} width="1280" height="720" class="absolute inset-0 w-full h-full object-contain" class:hidden={active!=='websocket'}></canvas>
        <img bind:this={image} alt="Received MJPEG benchmark frames" class="absolute inset-0 w-full h-full object-contain" class:hidden={active!=='mjpeg'}/>
        {#if active==='none'}<p class="absolute inset-0 flex items-center justify-center text-slate-400 text-sm p-4">Show preview to align the camera.</p>{/if}
        </div>
        {#if previewError}<p class="p-2 text-xs text-red-400">{previewError}</p>{/if}
        {#if previewing}<p class="px-2 text-xs text-sky-300">{previewBackend} · {referenceStatus}</p>{/if}
        <p class="p-2 text-xs text-slate-400">Keep all four green corners visible in this feed. Timed runs use this same corner.</p>
    </aside>
    <canvas bind:this={scan} width="480" height="360" class="hidden" aria-hidden="true"></canvas>
    <div class="overflow-auto"><table class="w-full text-sm text-left"><thead><tr><th>Capture</th><th>Transport</th><th>Size</th><th>Frame observations/s</th><th>Optical samples</th><th>Optical p50</th><th>Optical p95</th><th>Result</th></tr></thead><tbody>
        {#each summaries as item}<tr class="border-t border-slate-700"><td>{item.backend}</td><td>{item.mode}</td><td>{item.width}×{item.height}</td><td>{item.uniqueOpticalFps?.toFixed(1)??'—'} fresh / {item.presentedFps?.toFixed(1)??'—'} sampled</td><td>{item.opticalSamples}</td><td>{item.opticalP50Ms?.toFixed(1)??'Unmeasured'}</td><td>{item.opticalP95Ms?.toFixed(1)??'Unmeasured'}</td><td>{item.error||item.status}</td></tr>{/each}
    </tbody></table></div>
    <p class="text-sm text-slate-400">Optical results include exposure, camera buffering, encoding, network, decode and browser presentation scheduling. Reference codes use this laptop’s epoch clock in 10 ms units, so a second browser window on the same laptop also works. Codes update every 50 ms; fresh optical observations are capped at 20/s and are not camera FPS. Physical screen scanout is not instrumented; allow 10 ms timestamp quantization plus the source and receiver refresh periods. MJPEG frame observations use display sampling and can repeat the same frame. A missing pattern, CRC failure, or unreadable corner produces no latency value. WebRTC uses the production adaptive client, so scaling changes are retained in its metrics. No rover motion is commanded.</p>
</main>

<style>
    .feed-corner{position:fixed;right:16px;bottom:16px;width:300px;max-width:45vw;background:#0f172a;border:1px solid #475569;border-radius:8px;z-index:20;box-shadow:0 6px 30px #0008;}
    .benchmark-layout{padding-right:min(340px,46vw);}
    @media(min-width:900px){.benchmark-layout{padding-right:340px;}}
    @media(max-width:899px){.feed-corner{width:240px;max-width:50vw;}}
</style>
