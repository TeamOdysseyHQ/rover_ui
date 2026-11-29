// A changing screen reference is decoded from received camera pixels. All times
// use the displaying laptop's monotonic clock, independent of the rover clock.
export function crc8(value) {
    let crc = 0;
    for (const byte of [(value >> 8) & 255, value & 255]) {
        crc ^= byte;
        for (let i = 0; i < 8; i++) crc = ((crc << 1) ^ (crc & 128 ? 7 : 0)) & 255;
    }
    return crc;
}
export function patternBits(counter) {
    const code = ((counter & 65535) << 8) | crc8(counter);
    return Array.from({ length: 24 }, (_, i) => (code >>> (23 - i)) & 1);
}
export function decodeBits(bits, inverse) {
    if (bits.length !== 24 || inverse.length !== 24 || bits.some((bit, i) => bit === inverse[i])) return null;
    const code = bits.reduce((value, bit) => value * 2 + bit, 0);
    const counter = code >>> 8;
    return crc8(counter) === (code & 255) ? counter : null;
}
export function opticalEpochLatency(counter, receivedEpochMs) {
    if(counter==null)return null;
    const ticks=Math.floor(receivedEpochMs/10), sourceTicks=counter&65535;
    const ageTicks=((ticks%65536)-sourceTicks+65536)%65536;
    const age=ageTicks*10+(receivedEpochMs%10);
    return age<=30000?age:null;
}
function projectivePoint(corners,u,v) {
    const matrix=[];
    for(const [i,[x,y]] of [[0,[0,0]],[1,[1,0]],[2,[0,1]],[3,[1,1]]]){
        const p=corners[i];
        matrix.push([x,y,1,0,0,0,-p.x*x,-p.x*y,p.x]);
        matrix.push([0,0,0,x,y,1,-p.y*x,-p.y*y,p.y]);
    }
    for(let c=0;c<8;c++){
        let best=c;for(let r=c+1;r<8;r++)if(Math.abs(matrix[r][c])>Math.abs(matrix[best][c]))best=r;
        if(Math.abs(matrix[best][c])<1e-8)return null;
        [matrix[c],matrix[best]]=[matrix[best],matrix[c]];
        const pivot=matrix[c][c];for(let j=c;j<9;j++)matrix[c][j]/=pivot;
        for(let r=0;r<8;r++)if(r!==c){const factor=matrix[r][c];for(let j=c;j<9;j++)matrix[r][j]-=factor*matrix[c][j];}
    }
    const h=matrix.map(row=>row[8]),denominator=h[6]*u+h[7]*v+1;
    return [(h[0]*u+h[1]*v+h[2])/denominator,(h[3]*u+h[4]*v+h[5])/denominator];
}
export function drawPattern(ctx, counter) {
    const { width: w, height: h } = ctx.canvas;
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#00d000';
    for (const [x, y] of [[.05,.05],[.95,.05],[.05,.95],[.95,.95]]) ctx.fillRect((x-.025)*w,(y-.025)*h,.05*w,.05*h);
    patternBits(counter).forEach((bit, i) => {
        ctx.fillStyle = bit ? '#000' : '#fff'; ctx.fillRect((.1+i*.8/24)*w,.2*h,.8*w/24,.27*h);
        ctx.fillStyle = bit ? '#fff' : '#000'; ctx.fillRect((.1+i*.8/24)*w,.53*h,.8*w/24,.27*h);
    });
}
export function readPattern({ data, width, height }) {
    const visited = new Uint8Array(width * height);
    const green = index => data[index*4+1] > 75 && data[index*4+1] > data[index*4]*1.4+20 && data[index*4+1] > data[index*4+2]*1.4+20;
    const marks = [];
    for (let start = 0; start < visited.length; start++) {
        if (visited[start] || !green(start)) continue;
        const stack = [start]; visited[start] = 1;
        let count=0, sx=0, sy=0;
        while(stack.length) {
            const index=stack.pop(), x=index%width, y=Math.floor(index/width);
            count++; sx+=x; sy+=y;
            for (const next of [x>0?index-1:-1,x+1<width?index+1:-1,y>0?index-width:-1,y+1<height?index+width:-1]) {
                if(next>=0 && !visited[next] && green(next)) {visited[next]=1;stack.push(next);}
            }
        }
        if(count>=4) marks.push({x:sx/count,y:sy/count,count});
    }
    if(marks.length<4) return null;
    const corners=marks.sort((a,b)=>b.count-a.count).slice(0,4).sort((a,b)=>a.y-b.y);
    const top=corners.slice(0,2).sort((a,b)=>a.x-b.x), bottom=corners.slice(2).sort((a,b)=>a.x-b.x);
    if(top[1].x-top[0].x<60 || bottom[0].y-top[0].y<20) return null;
    // A planar homography handles the screen's perspective instead of shifting
    // narrow barcode cells when the camera is slightly off-axis.
    const bitAt=(x,y)=>{
        const u=(x-.05)/.9,v=(y-.05)/.9;
        const point=projectivePoint([top[0],top[1],bottom[0],bottom[1]],u,v);
        if(!point)return null;
        const px=Math.round(point[0]),py=Math.round(point[1]);
        if(px<1 || py<1 || px>=width-1 || py>=height-1) return null;
        let luminance=0;
        for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){const i=((py+dy)*width+px+dx)*4;luminance+=(data[i]+data[i+1]+data[i+2])/3;}
        return luminance/9<125?1:0;
    };
    const first=[],second=[];
    for(let i=0;i<24;i++){first.push(bitAt(.1+(i+.5)*.8/24,.335));second.push(bitAt(.1+(i+.5)*.8/24,.665));}
    if(first.includes(null)||second.includes(null))return null;
    return decodeBits(first,second);
}
export function quantile(values, fraction) {
    if(!values.length)return null;
    const sorted=[...values].sort((a,b)=>a-b);
    return sorted[Math.max(0,Math.ceil(sorted.length*fraction)-1)];
}
export function summarizeRun(run) {
    const valid=run.samples.filter(sample=>sample.opticalLatencyMs!=null);
    const latencies=valid.map(sample=>sample.opticalLatencyMs);
    const span=run.samples.length>1?(run.samples.at(-1).timeMs-run.samples[0].timeMs)/1000:0;
    return {...run.config,status:run.error?'failed':run.endedAt?'complete':'running',error:run.error||null,frames:run.samples.length,
        presentedFps:span?(run.samples.length-1)/span:null,opticalSamples:valid.length,
        opticalP50Ms:quantile(latencies,.5),opticalP95Ms:quantile(latencies,.95),
        uniqueOpticalFps:span?new Set(valid.map(sample=>sample.counter)).size/span:null,
        firstFrameMs:run.firstFrameMs??null,metrics:run.metrics??null};
}
