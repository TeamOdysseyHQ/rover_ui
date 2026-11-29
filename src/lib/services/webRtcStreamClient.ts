import { FrameLatencySampler, WebRtcStatsSampler, type WebRtcMetrics } from './webRtcMetrics.ts';
export type { WebRtcMetrics } from './webRtcMetrics.ts';
export const WEBRTC_TARGET_FPS = 24;

type WebRtcState = 'disconnected' | 'connecting' | 'connected' | 'error';
export type WebRtcStage = 'capability' | 'offer' | 'gathering' | 'signaling' | 'answer' | 'transport' | 'playback' | 'frames';
export type StreamError = Error & { status?: number; stage?: WebRtcStage };
type Session = {
	pc: RTCPeerConnection;
	video: HTMLVideoElement;
	controller: AbortController;
	stream: MediaStream | null;
	deleteUrl: string | null;
	established: boolean;
	metricsTimer?: ReturnType<typeof setTimeout>;
	disconnectTimer?: ReturnType<typeof setTimeout>;
	feedbackUrl?: string;
	feedbackPending?: boolean;
	timingChannel?: RTCDataChannel;
	timingTimer?: ReturnType<typeof setTimeout>;
	frameCallback?: number;
	latency: FrameLatencySampler;
	targetFps: number;
	scale: number;
};

function stageError(reason: unknown, stage: WebRtcStage): StreamError {
	const error: StreamError = reason instanceof Error ? reason : new Error(String(reason));
	if (error.name !== 'AbortError' && !error.stage) error.stage = stage;
	return error;
}

/** Observe browser presentation separately from an established ICE connection. */
function waitForFirstFrame(video: HTMLVideoElement, signal: AbortSignal): Promise<void> {
	// Non-DOM consumers (including server-side tests) have no presentation surface.
	if (typeof video.addEventListener !== 'function') return Promise.resolve();
	return new Promise((resolve, reject) => {
		let callbackId: number | undefined;
		const cleanup = () => {
			if (callbackId !== undefined) video.cancelVideoFrameCallback?.(callbackId);
			video.removeEventListener('loadeddata', check);
			video.removeEventListener('playing', check);
			video.removeEventListener('error', failed);
			signal.removeEventListener('abort', abort);
		};
		const finish = () => { cleanup(); resolve(); };
		const abort = () => { cleanup(); reject(stageError(signal.reason, 'frames')); };
		const failed = () => { cleanup(); reject(stageError(new Error(`Video decoder failed${video.error ? ` (code ${video.error.code})` : ''}`), 'playback')); };
		const check = () => {
			if (signal.aborted) abort();
			else if (typeof video.requestVideoFrameCallback !== 'function' && video.readyState >= 2 && video.videoWidth > 0 && !video.paused) finish();
		};
		signal.addEventListener('abort', abort, { once: true });
		video.addEventListener('loadeddata', check);
		video.addEventListener('playing', check);
		video.addEventListener('error', failed);
		if (typeof video.requestVideoFrameCallback === 'function') callbackId = video.requestVideoFrameCallback(finish);
		check();
	});
}

function errorMessage(status: number): string {
	switch (status) {
		case 400: return 'Camera not started — click Start first';
		case 404: return 'Camera not found';
		case 429: return 'Too many viewers — try MJPEG mode';
		case 503: return 'ROS not connected';
		default: return `WebRTC negotiation failed (HTTP ${status})`;
	}
}

// Bound native WebRTC promises as well as fetch. Cancellation must not wait
// for ICE gathering or a pending SDP operation to finish.
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
	return new Promise((resolve, reject) => {
		const abort = () => reject(signal.reason);
		if (signal.aborted) abort();
		else signal.addEventListener('abort', abort, { once: true });
		promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
	});
}

function waitForPeer(pc: RTCPeerConnection, event: string, ready: () => boolean, signal: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		const cleanup = () => {
			pc.removeEventListener(event, check);
			signal.removeEventListener('abort', abort);
		};
		const abort = () => { cleanup(); reject(signal.reason); };
		const check = () => {
			if (signal.aborted) abort();
			else if (ready()) { cleanup(); resolve(); }
		};
		pc.addEventListener(event, check);
		signal.addEventListener('abort', abort, { once: true });
		check();
	});
}

export class WebRtcStreamClient {
	private session: Session | null = null;
	private state: WebRtcState = 'disconnected';
	private timeoutMs: number;
	private firstFrameTimeoutMs: number;
	private onStateChangeCallback: ((state: WebRtcState) => void) | null = null;
	private onErrorCallback: ((err: StreamError) => void) | null = null;
	private onMetricsCallback: ((metrics: WebRtcMetrics) => void) | null = null;

	constructor(timeoutMs = 20000, firstFrameTimeoutMs = 8000) {
		this.timeoutMs = timeoutMs;
		this.firstFrameTimeoutMs = firstFrameTimeoutMs;
	}
	onStateChange(cb: (state: WebRtcState) => void): void { this.onStateChangeCallback = cb; }
	onError(cb: (err: StreamError) => void): void { this.onErrorCallback = cb; }
	onMetrics(cb: (metrics: WebRtcMetrics) => void): void { this.onMetricsCallback = cb; }
	getState(): WebRtcState { return this.state; }

	private setState(state: WebRtcState): void {
		if (this.state === state) return;
		this.state = state;
		this.onStateChangeCallback?.(state);
	}

	private async release(session: Session): Promise<void> {
		if (session.metricsTimer) clearTimeout(session.metricsTimer);
		if (session.disconnectTimer) clearTimeout(session.disconnectTimer);
		if (session.timingTimer) clearTimeout(session.timingTimer);
		if (session.timingChannel) {
			session.timingChannel.onmessage = null;
			session.timingChannel.onopen = null;
			session.timingChannel.close();
		}
		if (session.frameCallback !== undefined) session.video.cancelVideoFrameCallback?.(session.frameCallback);
		session.pc.ontrack = null;
		session.pc.onconnectionstatechange = null;
		session.pc.close();
		if (session.stream && session.video.srcObject === session.stream) session.video.srcObject = null;
		const deleteUrl = session.deleteUrl;
		session.deleteUrl = null;
		// Old servers do not return a peer ID. Closing the local peer lets ICE
		// clean it up there; NEVER fall back to the legacy close-all endpoint.
		if (!deleteUrl) return;
		try {
			const response = await fetch(deleteUrl, { method: 'DELETE', signal: AbortSignal.timeout(5000) });
			if (!response.ok) console.warn(`[WebRTC] Peer cleanup returned HTTP ${response.status}`);
		} catch (error) { console.warn('[WebRTC] Peer cleanup failed:', error); }
	}

	/** Receive video; resolve only when ICE/DTLS actually connects. */
	async connect(offerUrl: string, video: HTMLVideoElement, fps = WEBRTC_TARGET_FPS): Promise<void> {
		if (this.session) return;
		this.setState('connecting');
		const controller = new AbortController();
		const signal = controller.signal;
		const timer = setTimeout(() => controller.abort(new DOMException('WebRTC connection timed out', 'TimeoutError')), this.timeoutMs);
		let session: Session | null = null;
		let stage: WebRtcStage = 'capability';
		try {
			const pc = new RTCPeerConnection({ iceServers: [] });
			session = {
				pc,
				video,
				controller,
				stream: null,
				deleteUrl: null,
				established: false,
				targetFps: fps,
				scale: 1,
				latency: new FrameLatencySampler(),
			};
			this.session = session;
			const current = session;
			pc.ontrack = (event) => {
				if (this.session !== current || signal.aborted) return;
				current.stream = event.streams?.[0] ?? new MediaStream([event.track]);
				video.srcObject = current.stream;
			};
			pc.onconnectionstatechange = () => {
				if (this.session !== current) return;
				if (pc.connectionState === 'connected') {
					if (current.disconnectTimer) clearTimeout(current.disconnectTimer);
					current.disconnectTimer = undefined;
					if (current.established) this.setState('connected');
				}
				else if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
					const error = stageError(new Error(`WebRTC transport ${pc.connectionState}`), 'transport');
					controller.abort(error);
					if (current.established) {
						this.session = null;
						this.setState('error');
						void this.release(current);
						this.onErrorCallback?.(error);
					}
				} else if (pc.connectionState === 'disconnected') {
					this.setState('disconnected');
					if (current.established && !current.disconnectTimer) {
						current.disconnectTimer = setTimeout(() => {
							if (this.session !== current || pc.connectionState !== 'disconnected') return;
							const error = stageError(new Error('WebRTC transport disconnected for 5 seconds'), 'transport');
							controller.abort(error);
							this.session = null;
							this.setState('error');
							void this.release(current);
							this.onErrorCallback?.(error);
						}, 5000);
					}
				}
			};

			if (typeof pc.createDataChannel === 'function') {
				current.timingChannel = pc.createDataChannel('timing', { ordered: false, maxRetransmits: 0 });
			}
			const transceiver = pc.addTransceiver('video', { direction: 'recvonly' });
			if (typeof RTCRtpReceiver !== 'undefined' && transceiver?.setCodecPreferences) {
				const codecs = RTCRtpReceiver.getCapabilities('video')?.codecs.filter(codec => codec.mimeType.toLowerCase() === 'video/h264');
				if (!codecs?.length) throw stageError(new Error('This browser does not support H.264 video'), 'capability');
				transceiver.setCodecPreferences(codecs);
				if ('jitterBufferTarget' in transceiver.receiver) transceiver.receiver.jitterBufferTarget = 0;
				if ('playoutDelayHint' in transceiver.receiver) Reflect.set(transceiver.receiver, 'playoutDelayHint', 0);
			}
			stage = 'offer';
			const offer = await abortable(pc.createOffer(), signal);
			signal.throwIfAborted();
			await abortable(pc.setLocalDescription(offer), signal);
			stage = 'gathering';
			await waitForPeer(pc, 'icegatheringstatechange', () => pc.iceGatheringState === 'complete', signal);
			signal.throwIfAborted();
			stage = 'signaling';
			const negotiation = fetch(offerUrl, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ sdp: pc.localDescription!.sdp, type: pc.localDescription!.type, fps }),
				signal: AbortSignal.timeout(this.timeoutMs),
			}).then(async response => {
				const answer = await response.json().catch(() => ({}));
				if (typeof answer.peer_id === 'string' && answer.peer_id) {
					const url = new URL(offerUrl);
					url.pathname = url.pathname.replace(/\/offer\/?$/, '') + '/connections/' + encodeURIComponent(answer.peer_id);
					if (typeof answer.topic === 'string') url.searchParams.set('topic_name', answer.topic);
					current.deleteUrl = url.toString();
					if (answer.adaptive_quality === true) {
						url.pathname += '/feedback';
						current.feedbackUrl = url.toString();
					}
					if (signal.aborted || this.session !== current) void this.release(current);
				}
				return { response, answer };
			});
			const { response, answer } = await abortable(negotiation, signal);
			if (!response.ok) throw Object.assign(new Error(answer.detail ?? errorMessage(response.status)), { status: response.status });
			if (Number.isFinite(answer.target_fps) && answer.target_fps > 0) current.targetFps = answer.target_fps;
			signal.throwIfAborted();
			stage = 'answer';
			await abortable(pc.setRemoteDescription({ type: answer.type, sdp: answer.sdp }), signal);
			stage = 'transport';
			await waitForPeer(pc, 'connectionstatechange', () => pc.connectionState === 'connected', signal);
			signal.throwIfAborted();
			clearTimeout(timer);
			// ICE can connect while a blocked player or decoder still shows black.
			// Keep a separate, bounded deadline; no frame is not proof of a network fault.
			stage = 'frames';
			const frameController = new AbortController();
			const frameTimer = setTimeout(() => frameController.abort(stageError(new DOMException('WebRTC transport connected, but no video frame was presented within the deadline; check camera output, decoder, and browser playback', 'TimeoutError'), 'frames')), this.firstFrameTimeoutMs);
			const frameSignal = AbortSignal.any([signal, frameController.signal]);
			try {
				const presented = waitForFirstFrame(video, frameSignal);
				// Observe both promises immediately. A rejected play() must not become
				// unhandled while waiting for the first frame or a replacement session.
				const playing = typeof video.play === 'function'
					? Promise.resolve().then(() => video.play()).catch(error => { throw stageError(error, 'playback'); })
					: Promise.resolve();
				await abortable(Promise.all([presented, playing]), frameSignal);
			} finally { clearTimeout(frameTimer); frameController.abort(); }
			signal.throwIfAborted();
			current.established = true;
			this.setState('connected');
			this.startMetrics(current);
			this.startFrameTiming(current);
		} catch (reason) {
			const error = stageError(reason, stage);
			if (session) void this.release(session);
			// An intentional disconnect or replacement owns the current state.
			if (!session || this.session === session) {
				this.session = null;
				this.setState('error');
				this.onErrorCallback?.(error);
			}
			throw error;
		} finally { clearTimeout(timer); }
	}

	private startMetrics(session: Session): void {
		if (typeof session.pc.getStats !== 'function') return;
		const sampler = new WebRtcStatsSampler();
		let statsPending = false;
		const poll = async () => {
			if (this.session !== session || session.controller.signal.aborted) return;
			try {
				// getStats has no native cancellation. Do not stack native calls
				// behind a hung sample even after its timeout has expired.
				if (statsPending) return;
				statsPending = true;
				let request: Promise<RTCStatsReport>;
				try { request = session.pc.getStats(); }
				catch (error) { statsPending = false; throw error; }
				request.then(() => { statsPending = false; }, () => { statsPending = false; });
				const statsSignal = AbortSignal.any([session.controller.signal, AbortSignal.timeout(1500)]);
				const stats = await abortable(request, statsSignal);
				if (this.session !== session) return;
				const metrics = sampler.sample(stats);
				if (metrics) {
					// A slow feedback endpoint must not delay delivered-FPS updates.
					this.onMetricsCallback?.({
						...metrics,
						targetFps: session.targetFps,
						scale: session.scale,
						adaptiveQuality: !!session.feedbackUrl,
						...session.latency.metrics(),
					});
					// Hidden tabs can throttle decoding; do not downgrade the stream for that.
					if (session.feedbackUrl && !session.feedbackPending && session.pc.connectionState === 'connected' && (typeof document === 'undefined' || !document.hidden)) {
						void this.sendFeedback(session, metrics);
					}
				}
			} catch (error) {
				if (!session.controller.signal.aborted) console.debug('[WebRTC] Metrics sample unavailable:', error);
			} finally {
				if (this.session === session && !session.controller.signal.aborted) session.metricsTimer = setTimeout(poll, 2000);
			}
		};
		void poll();
	}

	private startFrameTiming(session: Session): void {
		if (!session.timingChannel || typeof session.video.requestVideoFrameCallback !== 'function') return;
		const frame = (now: number, metadata: VideoFrameCallbackMetadata) => {
			if (this.session !== session || session.controller.signal.aborted) return;
			if ('rtpTimestamp' in metadata && typeof metadata.rtpTimestamp === 'number') {
				session.latency.record(metadata.rtpTimestamp, performance.timeOrigin + now);
			}
			session.frameCallback = session.video.requestVideoFrameCallback(frame);
		};
		session.frameCallback = session.video.requestVideoFrameCallback(frame);
		const channel = session.timingChannel;
		channel.onmessage = event => {
			if (this.session !== session || typeof event.data !== 'string') return;
			const received = performance.timeOrigin + performance.now();
			try {
				const value: unknown = JSON.parse(event.data);
				if (value && typeof value === 'object' && 'client_sent_ms' in value && typeof value.client_sent_ms === 'number') {
					session.latency.sample(value, value.client_sent_ms, received);
				}
			} catch {}
		};
		let probes = 0;
		const ping = () => {
			if (this.session !== session || session.controller.signal.aborted || channel.readyState !== 'open') return;
			if (channel.bufferedAmount < 1024) {
				channel.send(JSON.stringify({
					client_sent_ms: performance.timeOrigin + performance.now(),
					include_frames: probes % 2 === 1,
				}));
			}
			session.timingTimer = setTimeout(ping, probes++ < 9 ? 30 : 1000);
		};
		channel.onopen = ping;
		if (channel.readyState === 'open') ping();
	}

	private async sendFeedback(session: Session, metrics: Omit<WebRtcMetrics, 'targetFps' | 'scale' | 'adaptiveQuality'>): Promise<void> {
		session.feedbackPending = true;
		const signal = AbortSignal.any([session.controller.signal, AbortSignal.timeout(3000)]);
		try {
			const response = await abortable(fetch(session.feedbackUrl!, {
				method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
				body: JSON.stringify({ received_fps: metrics.fps, loss_ratio: metrics.lossRatio, jitter_ms: metrics.jitterMs, decode_ms: metrics.decodeMs }),
			}), signal);
			if (this.session !== session) return;
			if (response.ok) {
				const profile = await abortable(response.json(), signal);
				if (Number.isFinite(profile.scale) && profile.scale >= 0.5 && profile.scale <= 1 && this.session === session) {
					session.scale = profile.scale;
					// Publish the scale with the next stats snapshot. Re-emitting the
					// old sample here would overwrite newer FPS with stale feedback.
				}
			} else if (response.status === 404 || response.status === 405) session.feedbackUrl = undefined;
		} catch (error) {
			if (!session.controller.signal.aborted) console.debug('[WebRTC] Adaptive feedback unavailable:', error);
		} finally { session.feedbackPending = false; }
	}

	/** Keep the old argument for callers; cleanup uses the original peer's URL. */
	async disconnect(_legacyDeleteUrl?: string): Promise<void> {
		const session = this.session;
		this.session = null;
		this.setState('disconnected');
		if (!session) return;
		session.controller.abort(new DOMException('WebRTC connection cancelled', 'AbortError'));
		await this.release(session);
	}
}
