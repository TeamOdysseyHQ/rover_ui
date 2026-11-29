import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectCameraMode } from '../src/lib/services/cameraStreamProfile.js';
import { WebRtcStatsSampler } from '../src/lib/services/webRtcMetrics.ts';

const formats = [
    { fourcc: 'YUYV', resolutions: [{ width: 1280, height: 720, frame_rates: [10, 5] }] },
    { fourcc: 'MJPG', resolutions: [{ width: 1280, height: 720, frame_rates: [60, 30] }, { width: 1920, height: 1080, frame_rates: [15] }] },
];

test('FPS and pixel format are selected for this camera and this resolution', () => {
    assert.equal(selectCameraMode(formats, 1280, 720).fps, 60);
    assert.equal(selectCameraMode(formats, 1280, 720).pixelFormat, 'MJPG');
    assert.equal(selectCameraMode(formats, 1920, 1080).fps, 15);
    assert.equal(selectCameraMode([formats[0]], 1280, 720).fps, 10);
});

test('unknown mode keeps a reported fallback without inventing capability', () => {
    assert.deepEqual(selectCameraMode([], 640, 480, 15), { fps: 15, pixelFormat: undefined, advertisedFps: null, verified: false });
    assert.equal(selectCameraMode([], 640, 480, NaN).fps, 30);
});

test('equal advertised rates prefer the measured MJPG capture format', () => {
    const equal = ['YUYV', 'MJPG'].map(fourcc => ({
        fourcc,
        resolutions: [{ width: 640, height: 480, frame_rates: [30] }],
    }));
    assert.equal(selectCameraMode(equal, 640, 480).pixelFormat, 'MJPG');
});

test('advertised FPS remains visible when the stream ceiling is lower', () => {
    const result = selectCameraMode([{ fourcc: 'MJPG', resolutions: [{ width: 640, height: 480, frame_rates: [120] }] }], 640, 480);
    assert.equal(result.fps, 60);
    assert.equal(result.advertisedFps, 120);
});



test('mode selection does not synthesize 60 FPS when 30 is the supported rate below the ceiling', () => {
    const result = selectCameraMode([{ fourcc: 'MJPG', resolutions: [{ width: 640, height: 480, frame_rates: [120, 30] }] }], 640, 480);
    assert.equal(result.fps, 30);
});

const stats = (values = {}) => new Map([['video', {
    id: 'video', type: 'inbound-rtp', kind: 'video', timestamp: 0,
    framesDecoded: 0, bytesReceived: 0, packetsReceived: 0, packetsLost: 0, totalDecodeTime: 0, jitter: 0,
    ...values,
}]]);

test('WebRTC metrics calculate interval FPS, bitrate, loss and decode cost', () => {
    const sampler = new WebRtcStatsSampler();
    assert.equal(sampler.sample(stats()), null);
    const sample = sampler.sample(stats({ timestamp: 2000, framesDecoded: 60, bytesReceived: 250000, packetsReceived: 98, packetsLost: 2, totalDecodeTime: 0.12, jitter: 0.01 }));
    assert.deepEqual(sample, { fps: 30, bitrateBps: 1000000, lossRatio: 0.02, jitterMs: 10, decodeMs: 2 });
});

test('stat resets and reordered packets do not produce negative throughput/loss', () => {
    const sampler = new WebRtcStatsSampler();
    sampler.sample(stats({ framesDecoded: 60, bytesReceived: 10000, packetsReceived: 100, packetsLost: 10 }));
    assert.equal(sampler.sample(stats({ timestamp: 2000 })), null);
    const sample = sampler.sample(stats({ timestamp: 4000, packetsReceived: 100, packetsLost: -2 }));
    assert.equal(sample.lossRatio, 0);
    assert.equal(sample.fps, 0);
});

test('non-finite browser stats never enter adaptation feedback', () => {
    for (const field of ['timestamp', 'framesDecoded', 'bytesReceived', 'packetsReceived', 'packetsLost', 'totalDecodeTime', 'jitter']) {
        const sampler = new WebRtcStatsSampler();
        sampler.sample(stats());
        assert.equal(sampler.sample(stats({ timestamp: 2000, [field]: NaN })), null, field);
    }
});

test('FPS counters changing from received to decoded use a new baseline', () => {
    const sampler = new WebRtcStatsSampler();
    sampler.sample(stats({ framesDecoded: undefined, framesReceived: 100 }));
    assert.equal(sampler.sample(stats({ timestamp: 2000, framesDecoded: 24, framesReceived: 148 })), null);
    assert.equal(sampler.sample(stats({ timestamp: 4000, framesDecoded: 72, framesReceived: 196 })).fps, 24);
});

test('camera resolution uses advertised fallback and discards a stale selection', async () => {
    const { cameraResolutions, selectCameraResolution } = await import('../src/lib/services/cameraStreamProfile.js');
    const onlyVga = [{ fourcc: 'YUYV', resolutions: [{ width: 640, height: 480, frame_rates: [30] }] }];
    assert.deepEqual(selectCameraResolution(onlyVga, undefined, '640x480'), { width: 640, height: 480 });
    assert.deepEqual(selectCameraResolution(onlyVga, { width: 1280, height: 720 }), { width: 640, height: 480 });
    assert.deepEqual(cameraResolutions(onlyVga), [{ width: 640, height: 480 }]);
    assert.deepEqual(selectCameraResolution(formats, undefined, '1280x720'), { width: 1280, height: 720 });
});
