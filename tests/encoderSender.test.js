import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EncoderSender, encoderJoints } from '../src/lib/services/encoderSender.js';

const NAMES = ['base', 'joint_5', 'joint_3'];
const frame = (raw = 1024) => ({ channels: NAMES.map(name => ({ name, raw, degrees: raw * 360 / 4096, magnet: true })) });

test('joints carry the name, angle and raw count; invalid ones are null', () => {
    const input = frame(); input.channels[1].magnet = false; input.channels[2] = { name: 'joint_3', raw: null, degrees: null, magnet: false };
    const joints = encoderJoints(input);
    assert.deepEqual(joints[0], { name: 'base', angle: 90, raw: 1024 });
    assert.deepEqual(joints[1], { name: 'joint_5', angle: null, raw: null });
    assert.deepEqual(joints[2], { name: 'joint_3', angle: null, raw: null });
});

test('sends nothing until enabled, or while readings are not live', async () => {
    let calls = 0; const sender = new EncoderSender({ send: async () => { calls++; } });
    await sender.tick({ live: true, frame: frame() }); assert.equal(calls, 0);
    sender.setEnabled(true); await sender.tick({ live: false, frame: frame() }); assert.equal(calls, 0);
    const same = frame(); await sender.tick({ live: true, frame: same }); await sender.tick({ live: true, frame: same });
    assert.equal(calls, 1);
});

test('a slow request skips to the newest frame instead of queueing', async () => {
    const sent = []; let finish;
    const sender = new EncoderSender({ send: joints => { sent.push(joints[0].raw); return new Promise(resolve => { finish = resolve; }); } });
    sender.setEnabled(true);
    const first = sender.tick({ live: true, frame: frame(1) });
    await sender.tick({ live: true, frame: frame(2) }); finish(); await first;
    const last = sender.tick({ live: true, frame: frame(3) }); finish(); await last;
    assert.deepEqual(sent, [1, 3]);
});

test('a failure is shown and retried after a pause', async () => {
    let time = 0, fail = true, calls = 0;
    const sender = new EncoderSender({ now: () => time, send: async () => { calls++; if (fail) throw new Error('503'); } });
    sender.setEnabled(true); await sender.tick({ live: true, frame: frame() }); assert.equal(sender.error, '503');
    await sender.tick({ live: true, frame: frame() }); assert.equal(calls, 1);
    fail = false; time = 1000; await sender.tick({ live: true, frame: frame() });
    assert.equal(sender.error, ''); assert.equal(sender.sent, 1);
});
