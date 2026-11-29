/** Camera transport measurements. Does not start/stop capture or drive the rover.
 * Run from the UI checkout (ws is an existing dependency):
 * node tools/benchmarks/camera_transport_benchmark.mjs --mode websocket
 *   --base http://192.168.1.3:6767 --camera camera0 --seconds 15 --output result.json
 * Optional --clock inventory.json corrects server AFTER-ENCODE send timestamps.
 * These are receive-side measurements, never glass-to-glass latency.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { performance } from 'node:perf_hooks';
import WebSocket from 'ws';

const args = {};
for (let i = 2; i < process.argv.length; i += 2) {
  if (!process.argv[i].startsWith('--') || process.argv[i + 1] === undefined) throw new Error('Expected --name value pairs');
  args[process.argv[i].slice(2)] = process.argv[i + 1];
}
const mode = args.mode ?? 'websocket';
if (!['websocket', 'mjpeg'].includes(mode)) throw new Error('Mode must be websocket or mjpeg');
const seconds = Number(args.seconds ?? 15);
const fps = Number(args.fps ?? 30);
const quality = Number(args.quality ?? 85);
if (![seconds, fps, quality].every(Number.isFinite) || seconds < 1 || seconds > 180 || fps < 1 || fps > 60 || quality < 1 || quality > 100) throw new Error('Invalid duration, FPS, or quality');
if (!args.output) throw new Error('--output is required');
const base = new URL(args.base ?? 'http://192.168.1.3:6767');
const endpoint = new URL(`/api/nav/cameras/${encodeURIComponent(args.camera ?? 'camera0')}/${mode === 'websocket' ? 'ws' : 'stream'}`, base);
endpoint.searchParams.set('fps', fps);
endpoint.searchParams.set('quality', quality);
const clock = args.clock ? JSON.parse(await readFile(args.clock, 'utf8')).clock : null;
const offsetMs = clock?.estimate?.remote_minus_local_ms;
const uncertaintyMs = clock?.estimate?.uncertainty_ms;
const output = { mode, endpoint: endpoint.href, requestedFps: fps, requestedQuality: quality,
  startedLocalEpochMs: Date.now(), durationRequestedSeconds: seconds,
  boundaries: { timeToFirstFrame: 'Client connection request to complete JPEG received; excludes capture startup, decode, display',
    bandwidth: 'Application payload bytes received, excludes network protocol overhead',
    sendToReceiveAge: 'Clock-corrected backend AFTER-ENCODE send timestamp to client complete receive, excludes capture and encoding',
    endToEndOptical: 'Not measured by this script' },
  clockOffset: clock ? { remoteMinusLocalMs: offsetMs, uncertaintyMs, method: clock.method } : null,
  frames: [], statusMessages: [], bytesReceived: 0, errors: [] };
let previousHash = null;
let duplicates = 0;
let started = performance.now();
let firstFrameAt = null;
let finished;

function receive(jpeg, metadata = {}) {
  const elapsedMs = performance.now() - started;
  if (firstFrameAt === null) firstFrameAt = elapsedMs;
  const hash = createHash('sha256').update(jpeg).digest('hex');
  if (hash === previousHash) duplicates++;
  previousHash = hash;
  const receiveEpochMs = Date.now();
  output.frames.push({ elapsedMs, receiveEpochMs, jpegBytes: jpeg.length, jpegSha256: hash, ...metadata,
    sendToReceiveAgeMs: typeof offsetMs === 'number' && metadata.serverSendEpochMs != null
      ? receiveEpochMs + offsetMs - metadata.serverSendEpochMs : null });
}

async function websocket() {
  endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:';
  output.endpoint = endpoint.href;
  await new Promise(resolve => {
    const socket = new WebSocket(endpoint, { handshakeTimeout: 8000 });
    const timer = setTimeout(() => { socket.close(); socket.terminate(); resolve(); }, seconds * 1000);
    socket.on('message', (data, isBinary) => {
      output.bytesReceived += data.length;
      if (!isBinary) {
        try { output.statusMessages.push({ elapsedMs: performance.now() - started, message: JSON.parse(data.toString()) }); }
        catch { output.errors.push('Invalid status JSON'); }
        return;
      }
      if (data.length >= 24 && data.readUInt32LE(0) === 0x524f5652) {
        receive(data.subarray(24), { serverSendEpochMs: Number(data.readBigInt64LE(8)) / 1000,
          serverFrameNumber: data.readUInt32LE(16), quality: data[20] });
      } else if (data[0] === 0xff && data[1] === 0xd8) receive(data);
      else output.errors.push(`Invalid binary frame (${data.length} bytes)`);
    });
    socket.on('error', error => output.errors.push(error.message));
    socket.on('close', (code, reason) => { output.close = { code, reason: reason.toString() }; clearTimeout(timer); resolve(); });
  });
}

async function mjpeg() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), seconds * 1000);
  let reader;
  try {
    const response = await fetch(endpoint, { signal: controller.signal });
    output.httpStatus = response.status;
    output.contentType = response.headers.get('content-type');
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${(await response.text()).slice(0, 500)}`);
    reader = response.body.getReader();
    let buffer = Buffer.alloc(0);
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      output.bytesReceived += chunk.value.length;
      buffer = Buffer.concat([buffer, Buffer.from(chunk.value)]);
      while (true) {
        const begin = buffer.indexOf(Buffer.from([0xff, 0xd8]));
        if (begin === -1) { buffer = buffer.subarray(Math.max(0, buffer.length - 1)); break; }
        const end = buffer.indexOf(Buffer.from([0xff, 0xd9]), begin + 2);
        if (end === -1) { buffer = buffer.subarray(begin); break; }
        receive(buffer.subarray(begin, end + 2));
        buffer = buffer.subarray(end + 2);
      }
      if (buffer.length > 32 * 1024 * 1024) throw new Error('Malformed MJPEG stream exceeded frame size bound');
    }
  } catch (error) {
    if (!controller.signal.aborted) throw error;
  } finally {
    clearTimeout(timer);
    await reader?.cancel().catch(() => {});
  }
}

try { await (mode === 'websocket' ? websocket() : mjpeg()); }
catch (error) { output.errors.push(error.message); }
finally { finished = performance.now(); }
const elapsedSeconds = (finished - started) / 1000;
const intervals = output.frames.slice(1).map((frame, i) => frame.elapsedMs - output.frames[i].elapsedMs);
const quantile = (list, proportion) => {
  if (!list.length) return null;
  const sorted = [...list].sort((a, b) => a - b);
  return sorted[Math.ceil(proportion * sorted.length) - 1];
};
const ages = output.frames.map(frame => frame.sendToReceiveAgeMs).filter(value => value != null);
const frameSpan = output.frames.length > 1 ? (output.frames.at(-1).elapsedMs - output.frames[0].elapsedMs) / 1000 : 0;
output.summary = { elapsedSeconds, framesReceived: output.frames.length, timeToFirstCompleteJpegMs: firstFrameAt,
  receivedFramesPerSecond: output.frames.length / elapsedSeconds,
  steadyReceivedFramesPerSecond: frameSpan ? (output.frames.length - 1) / frameSpan : null,
  consecutiveIdenticalJpegs: duplicates,
  payloadMbps: output.bytesReceived * 8 / elapsedSeconds / 1e6,
  receiveIntervalP50Ms: quantile(intervals, .5), receiveIntervalP95Ms: quantile(intervals, .95),
  sendToReceiveAgeP50Ms: quantile(ages, .5), sendToReceiveAgeP95Ms: quantile(ages, .95) };
await mkdir(dirname(args.output), { recursive: true });
await writeFile(args.output, JSON.stringify(output, null, 2) + '\n');
console.log(JSON.stringify({ output: args.output, ...output.summary, errors: output.errors }));
if (output.errors.length || !output.frames.length) process.exitCode = 1;
