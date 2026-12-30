const RETRY_MS = 1000;

/** The body for POST /api/arm/arm_encoder_joints. No magnet means no valid angle. */
export function encoderJoints(frame) {
    return frame.channels.map(channel => {
        const valid = channel.raw !== null && channel.magnet;
        return { name: channel.name, angle: valid ? channel.degrees : null, raw: valid ? channel.raw : null };
    });
}

/**
 * Forwards encoder frames, one request at a time. Call tick() on a timer: it
 * always sends the newest frame, so a slow link skips readings, never queues them.
 */
export class EncoderSender {
    constructor({ send, now = () => performance.now() }) {
        this.send = send; this.now = now;
        this.enabled = false; this.busy = false; this.sent = 0; this.error = '';
        this.lastFrame = null; this.retryAt = 0;
    }

    setEnabled(enabled) { this.enabled = enabled; this.error = ''; this.retryAt = 0; }

    async tick({ live, frame }) {
        if (!this.enabled || !live || this.busy || frame === this.lastFrame || this.now() < this.retryAt) return;
        this.busy = true; this.lastFrame = frame;
        try { await this.send(encoderJoints(frame)); this.sent++; if (this.enabled) this.error = ''; }
        catch (error) {
            this.retryAt = this.now() + RETRY_MS;
            if (this.enabled) this.error = error?.message ?? String(error);
        } finally { this.busy = false; }
    }
}
