import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EncoderSerial, parseEncoderLine, turnDegrees } from '../src/lib/services/encoderSerial.js';

const NAMES = ['base', 'joint_5', 'joint_3', 'joint_4', 'joint_2', 'trigger', 'joint_1'];
const settle = () => new Promise(resolve => setTimeout(resolve, 5));
function line(seq, raw = [0, 1024, 2048, 3072, 4095, -1, 7], magnets = 0b1011111) {
    const body = `ENC,${seq},${seq * 20},${magnets},${raw.map((value, index) => `${NAMES[index]}=${value}`).join(',')}`;
    const checksum = [...body].reduce((sum, char) => sum ^ char.charCodeAt(0), 0);
    return `${body}*${checksum.toString(16).toUpperCase().padStart(2, '0')}\n`;
}

function fakePort() {
    const port = {
        readable: null, opened: 0, closed: 0, signals: null,
        async open() { port.opened++; port.renew(); },
        renew() { port.readable = new ReadableStream({ start: controller => { port.controller = controller; } }); },
        async setSignals(signals) { port.signals = signals; },
        async close() { port.closed++; port.readable = null; },
        send: text => port.controller.enqueue(new TextEncoder().encode(text)),
        fail(replacement) { const old = port.controller; port.readable = null; if (replacement) port.renew(); old.error(new Error('serial error')); }
    };
    return port;
}
function setup(port = fakePort()) {
    const serial = new EventTarget(); serial.requestPort = async () => port;
    let time = 0;
    const encoder = new EncoderSerial({ serial, now: () => time });
    return { encoder, port, serial, tick: ms => { time += ms; } };
}

test('a valid line gives angles, missing encoders and magnet state', () => {
    const { seq, channels } = parseEncoderLine(line(5));
    assert.equal(seq, 5);
    assert.deepEqual(channels[1], { name: 'joint_5', raw: 1024, degrees: 90, magnet: true });
    assert.deepEqual(channels[5], { name: 'trigger', raw: null, degrees: null, magnet: false });
});

test('joint names come from the line, so a new mapping needs no change here', () => {
    const body = 'ENC,1,20,3,elbow=10,wrist=20';
    const checksum = [...body].reduce((sum, char) => sum ^ char.charCodeAt(0), 0).toString(16).toUpperCase().padStart(2, '0');
    assert.deepEqual(parseEncoderLine(`${body}*${checksum}`).channels.map(channel => channel.name), ['elbow', 'wrist']);
});

test('damaged, nameless, out-of-range and unrelated lines are rejected', () => {
    assert.equal(parseEncoderLine(line(5).replace('1024', '1025')), null);
    assert.equal(parseEncoderLine('ENC,33,1812,126,-1,1881,2734,1516,224,2463,3836*53'), null);
    assert.equal(parseEncoderLine(line(5, [0, 0, 0, 0, 0, 0, 4096])), null);
    assert.equal(parseEncoderLine('rst:0x1 (POWERON_RESET),boot:0x13'), null);
});

test('turns take the short way across zero', () => {
    assert.ok(Math.abs(turnDegrees(4090, 6) - 12 * 360 / 4096) < 1e-9);
    assert.ok(turnDegrees(6, 4090) < 0);
    assert.equal(turnDegrees(null, 5), null);
});

test('lines split across reads are joined; bad and missed ones are counted', async () => {
    const { encoder, port } = setup(); await encoder.connect();
    assert.deepEqual(port.signals, { dataTerminalReady: false, requestToSend: false });
    port.send(line(1).slice(0, 12)); port.send(line(1).slice(12) + 'junk\n' + line(4)); await settle();
    const state = encoder.snapshot();
    assert.equal(state.frame.seq, 4); assert.equal(state.rejected, 1); assert.equal(state.missed, 2);
    await encoder.dispose(); assert.equal(port.closed, 1);
});

test('old readings stop counting as live', async () => {
    const { encoder, port, tick } = setup(); await encoder.connect();
    port.send(line(1)); await settle(); assert.equal(encoder.snapshot().live, true);
    tick(600); assert.equal(encoder.snapshot().live, false);
    await encoder.dispose();
});

test('a recoverable serial error continues on the replacement stream', async () => {
    const { encoder, port } = setup(); await encoder.connect();
    port.fail(true); await settle(); port.send(line(2)); await settle();
    assert.equal(encoder.snapshot().live, true); assert.equal(port.opened, 1);
    await encoder.dispose();
});

test('unplugging disconnects and replugging resumes, but not after Disconnect', async () => {
    const { encoder, port, serial } = setup(); await encoder.connect();
    port.fail(false); await settle();
    assert.equal(encoder.snapshot().status, 'disconnected'); assert.match(encoder.snapshot().error, /unplugged/);
    encoder.onReplug({ target: port }); await settle();
    assert.equal(encoder.snapshot().status, 'connected');
    await encoder.disconnect(); encoder.onReplug({ target: port }); await settle();
    assert.equal(encoder.snapshot().status, 'disconnected'); assert.equal(port.opened, 2);
    serial.dispatchEvent(new Event('connect')); await encoder.dispose();
});

test('closing the picker is not an error; a busy port is', async () => {
    const f = setup(); f.serial.requestPort = async () => { throw Object.assign(new Error('none'), { name: 'NotFoundError' }); };
    await f.encoder.connect(); assert.equal(f.encoder.snapshot().error, ''); assert.equal(f.encoder.snapshot().status, 'disconnected');
    const port = fakePort(); port.open = async () => { throw new Error('busy'); };
    const g = setup(port); await g.encoder.connect(); assert.match(g.encoder.snapshot().error, /serial monitor/);
});

test('browsers without WebSerial report it as unsupported', () => {
    assert.equal(new EncoderSerial({ serial: undefined }).supported, false);
});

test('a silent port and unreadable output can be told apart', async () => {
    const { encoder, port } = setup(); await encoder.connect();
    assert.equal(encoder.snapshot().bytes, 0);
    port.send('ENCODER STATUS @ 1149 ms\n'); await settle();
    const state = encoder.snapshot();
    assert.ok(state.bytes > 0); assert.equal(state.frame, null); assert.equal(state.lastRejected, 'ENCODER STATUS @ 1149 ms');
    await encoder.dispose();
});
