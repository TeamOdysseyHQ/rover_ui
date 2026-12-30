/**
 * Reads the arm controller's ESP32 over WebSerial. encoderSender.js forwards the
 * readings to the rover.
 *
 * Line format, from print_serial_line() in ARMController's main.cpp:
 *   ENC,<seq>,<millis>,<magnet mask>,<name>=<raw>,...*<XOR checksum>
 * The joint names come from the firmware, so a mapping change needs no edit here.
 */

export const COUNTS_PER_TURN = 4096;
export const STALE_AFTER_MS = 500;
const BAUD_RATE = 115200;
const MAX_LINE = 256;
// USB serial chips found on ESP32 boards: CP210x, CH340, FTDI, Espressif native USB.
const USB_FILTERS = [0x10c4, 0x1a86, 0x0403, 0x303a].map(usbVendorId => ({ usbVendorId }));

/** Returns a frame, or null if the line is damaged or is not an encoder line. */
export function parseEncoderLine(line) {
    const match = /^(ENC,\d+,\d+,\d+(?:,\w+=-?\d+)+)\*([0-9A-F]{2})$/.exec(line.trim());
    if (!match) return null;
    let checksum = 0;
    for (const char of match[1]) checksum ^= char.charCodeAt(0);
    if (checksum !== parseInt(match[2], 16)) return null;
    const [, seq, millis, magnets, ...fields] = match[1].split(',');
    const joints = fields.map(field => { const [name, raw] = field.split('='); return { name, value: Number(raw) }; });
    if (joints.some(({ value }) => value < -1 || value >= COUNTS_PER_TURN)) return null;
    return {
        seq: Number(seq), millis: Number(millis),
        channels: joints.map(({ name, value }, index) => ({
            name,
            raw: value === -1 ? null : value,
            degrees: value === -1 ? null : value * 360 / COUNTS_PER_TURN,
            magnet: (Number(magnets) & (1 << index)) !== 0
        }))
    };
}

/** Shortest signed turn from one raw count to another, in degrees (-180 to 180). */
export function turnDegrees(from, to) {
    if (from === null || to === null || from === undefined || to === undefined) return null;
    const half = COUNTS_PER_TURN / 2;
    const counts = ((to - from + half) % COUNTS_PER_TURN + COUNTS_PER_TURN) % COUNTS_PER_TURN - half;
    return counts * 360 / COUNTS_PER_TURN;
}

/** Owns one serial port. Read snapshot() at whatever rate the display needs. */
export class EncoderSerial {
    constructor({ serial = globalThis.navigator?.serial, now = () => performance.now() } = {}) {
        this.serial = serial; this.now = now;
        this.status = 'disconnected'; this.error = '';
        this.port = null; this.reader = null; this.running = null; this.wanted = false;
        this.resetData();
        // Fires when an already permitted device is plugged back in.
        this.onReplug = event => { if (this.wanted && !this.running) void this.open(event.target); };
        this.serial?.addEventListener('connect', this.onReplug);
    }

    get supported() { return !!this.serial; }

    resetData() { this.bytes = 0; this.lastRejected = ''; this.frame = null; this.receivedAt = null; this.rejected = 0; this.missed = 0; this.arrivals = []; }

    snapshot() {
        const now = this.now();
        const ageMs = this.receivedAt === null ? null : now - this.receivedAt;
        const recent = this.arrivals.filter(time => now - time <= 1000);
        return {
            status: this.status, error: this.error, frame: this.frame, ageMs,
            live: this.status === 'connected' && ageMs !== null && ageMs < STALE_AFTER_MS,
            rateHz: recent.length, bytes: this.bytes, lastRejected: this.lastRejected, rejected: this.rejected, missed: this.missed
        };
    }

    /** Must be called from a click: the browser shows its port picker. */
    async connect() {
        if (!this.supported || this.status !== 'disconnected') return;
        let port;
        this.status = 'connecting'; this.error = '';
        try { port = await this.serial.requestPort({ filters: USB_FILTERS }); }
        catch (error) {
            this.status = 'disconnected';
            // NotFoundError means the picker was closed without choosing.
            if (error?.name !== 'NotFoundError') this.error = error?.message ?? String(error);
            return;
        }
        this.wanted = true;
        await this.open(port);
    }

    async open(port) {
        this.status = 'connecting'; this.error = ''; this.resetData();
        try { await port.open({ baudRate: BAUD_RATE }); }
        catch (error) {
            this.status = 'disconnected'; this.wanted = false;
            this.error = `Could not open the port. Close any other serial monitor and try again. (${error?.message ?? error})`;
            return;
        }
        if (!this.wanted) { this.status = 'disconnected'; await port.close().catch(() => {}); return; }
        this.port = port;
        // On ESP32 boards these two lines drive reset and boot mode. Release both.
        await port.setSignals({ dataTerminalReady: false, requestToSend: false }).catch(() => {});
        this.status = 'connected';
        this.running = this.readLoop(port).finally(() => { this.running = null; });
    }

    async readLoop(port) {
        const decoder = new TextDecoder();
        let buffer = '';
        // A framing or overrun error ends one stream; port.readable then supplies a new one.
        while (this.wanted && port.readable) {
            const reader = port.readable.getReader(); this.reader = reader;
            try {
                while (true) {
                    const { value, done } = await reader.read();
                    if (done) break;
                    this.bytes += value.length;
                    buffer += decoder.decode(value, { stream: true });
                    const lines = buffer.split('\n');
                    buffer = lines.pop();
                    if (buffer.length > MAX_LINE) { buffer = ''; this.rejected++; }
                    for (const line of lines) this.accept(line);
                }
            } catch (error) {
                if (this.wanted) this.error = error?.message ?? String(error);
            } finally { reader.releaseLock(); this.reader = null; }
        }
        await port.close().catch(() => {});
        this.port = null; this.status = 'disconnected';
        if (this.wanted) this.error = 'Encoder unplugged. It reconnects when you plug it back in.';
    }

    accept(line) {
        if (!line.trim()) return;
        const frame = parseEncoderLine(line);
        if (!frame) { this.rejected++; this.lastRejected = line.trim().slice(0, 80); return; }
        // A lower number means the ESP32 restarted, so nothing was missed.
        if (this.frame && frame.seq > this.frame.seq) this.missed += frame.seq - this.frame.seq - 1;
        this.error = ''; this.frame = frame; this.receivedAt = this.now();
        this.arrivals.push(this.receivedAt);
        while (this.receivedAt - this.arrivals[0] > 1000) this.arrivals.shift();
    }

    async disconnect() {
        this.wanted = false;
        await this.reader?.cancel().catch(() => {});
        await this.running;
        this.error = '';
    }

    async dispose() {
        this.serial?.removeEventListener('connect', this.onReplug);
        await this.disconnect();
    }
}
