import assert from 'node:assert/strict';
import { test } from 'node:test';
import { patternBits, decodeBits, summarizeRun, opticalEpochLatency, drawPattern, readPattern } from '../src/lib/services/opticalLatency.js';
test('optical reference verifies checksum and inverse row, including rollover',()=>{
    for(const value of [0,1,123,65535,65536]){
        const bits=patternBits(value),inverse=bits.map(bit=>1-bit);
        assert.equal(decodeBits(bits,inverse),value&65535);
        const corrupted=[...bits];corrupted[4]=1-corrupted[4];
        assert.equal(decodeBits(corrupted,corrupted.map(bit=>1-bit)),null);
        assert.equal(decodeBits(bits,bits),null);
    }
});
test('same-laptop epoch reference measures across browser instances and handles counter wrap',()=>{
    const source=1791500655350, received=source+127;
    assert.equal(opticalEpochLatency(Math.floor(source/10)&65535,received),127);
    assert.equal(opticalEpochLatency(null,received),null);
    assert.equal(opticalEpochLatency(Math.floor((source-60000)/10)&65535,received),null);
});
test('benchmarks never invent optical latency when a reference is missing',()=>{
    const result=summarizeRun({config:{mode:'webrtc'},samples:[{timeMs:0,opticalLatencyMs:null},{timeMs:100,opticalLatencyMs:null}]});
    assert.equal(result.opticalP50Ms,null);assert.equal(result.opticalSamples,0);assert.equal(result.presentedFps,10);
});
test('actual green-corner pixel decoder recovers an independently rasterized reference',()=>{
    const width=480,height=240,data=new Uint8ClampedArray(width*height*4);
    const ctx={canvas:{width,height},fillStyle:'#fff',fillRect(x,y,w,h){
        const color=this.fillStyle==='#fff'?[255,255,255,255]:this.fillStyle==='#000'?[0,0,0,255]:[0,208,0,255];
        for(let py=Math.ceil(y);py<y+h&&py<height;py++)for(let px=Math.ceil(x);px<x+w&&px<width;px++)data.set(color,(py*width+px)*4);
    }};
    drawPattern(ctx,41231);
    assert.equal(readPattern({data,width,height}),41231);
});
