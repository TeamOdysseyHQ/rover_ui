# Camera measurements, 9 October 2026

The C270 science camera and the Windows operator laptop were tested over the specified point-to-point Ethernet/radio LAN. All three browser transports were measured with V4L2 and native GStreamer capture at 640×480 and 1280×720, MJPG at 30 FPS. Every case in that matrix completed with readable optical samples. A second matrix completed the V4L2 320×240 cases and repeated 640×480; its GStreamer cases lost browser HTTP access and are excluded from performance selection.

## Optical results

Milliseconds, 15 seconds per case. These are screen-reference-to-browser-presentation estimates, including camera exposure/buffering, encoding, transport and decode. Four green corners, projective correction, inverse bits and CRC reject unreadable patterns. Both reference and receiver use this laptop's epoch clock. Allow 10 ms code quantization plus source/receiver refresh periods; physical panel scanout was not instrumented. They are not an independently instrumented sensor-exposure-to-panel-photon measurement.

| Capture | Size | MJPEG p50 / p95 | WebSocket p50 / p95 | WebRTC p50 / p95 |
| --- | --- | --- | --- | --- |
| V4L2 | 640×480 | 249.0 / 269.8 | **110.1 / 126.3** | 190.2 / 232.0 |
| V4L2 | 1280×720 | 315.4 / 338.2 | 158.8 / 222.8 | 227.3 / 249.2 |
| GStreamer | 640×480 | 152.3 / 174.1 | 127.8 / 150.2 | 148.9 / 174.2 |
| GStreamer | 1280×720 | 163.0 / 185.9 | 144.4 / 168.6 | 161.8 / 187.0 |
| V4L2, repeat | 640×480 | 246.7 / 268.7 | **102.0 / 114.7** | 182.6 / 234.9 |
| V4L2 | 320×240 | 215.5 / 240.8 | 99.5 / 112.2 | 147.2 / 195.4 |

Default: science camera V4L2, MJPG, 640×480, WebSocket at the advertised 30 FPS. The repeat's 240p advantage was below measurement resolution, so retain 480p detail. GStreamer clearly reduced MJPEG/WebRTC buffering in the complete matrix; it did not beat the confirmed WebSocket result. Keep it selectable when the API reports its native runtime available. Do not infer that installing GStreamer alone makes every transport faster.

## Speed, bandwidth and quality

WebSocket presented about 29.6–30.1 decoded frames/s; WebRTC about 29.6–29.8. MJPEG was sampled at the display refresh rate (about 143/s), which repeats frames and must not be called camera FPS. Fresh optical codes update at 20/s and are also not camera FPS. The C270 advertises at most 30 FPS in MJPG; raw YUYV at 720p advertises only 10 FPS. Raw-format and every advertised USB size were inventoried, but not optically benchmarked.

WebRTC negotiated VP8 over a direct UDP candidate on `192.168.1.3`, with measured RTT about 4–6 ms, zero reported packet loss and decode cost around 1–2 ms/frame. In these test-pattern scenes it used roughly 0.47–0.76 Mbps. WebSocket used roughly 9 Mbps at 480p and 18 Mbps at 720p in the initial matrix, adapting JPEG quality from 85 toward 90. These scene-dependent figures are retained in the run metrics; RTT is not end-to-end camera latency. No controlled PSNR/SSIM or scene-detail score was measured.

The GStreamer pipeline drains continuously through a one-buffer leaky queue and a one-buffer dropping appsink. Viewers share its latest BGR frame; stale frames are rejected. It uses installed GStreamer 1.20.3 GI bindings because the rover's OpenCV build lacks GStreamer. Native H.264/WebRTC encoder plugins were not installed; browser WebRTC continued through the existing VP8 path.

## Failures and validation

The repeat lost browser access during the first 240p GStreamer run, leaving only two optical samples. Later GStreamer cases failed or timed out. Both server processes remained alive, SSH worked and both APIs responded afterward. This is unresolved; those cases are not successful benchmarks. The original Firefox-only camera complaint also remains unconfirmed because native browser inspection approval timed out. The client now identifies offer, ICE, playback and first-frame failures rather than showing a connected transport as live video.

The benchmark no longer changes the dashboard API address. Camera panels no longer display unsynchronized rover timestamp differences as camera latency. The rover clock was about 43.5 seconds ahead, and the WebSocket timestamp is after encoding.

Validation: 130 UI tests passed and the production build passed. Three native GStreamer adapter tests and six camera API/lifecycle tests passed. The main rover API and ROS connection were healthy after testing. The native capture changes are prepared in the backend workspace; the running main API has not been replaced. The isolated camera server and its laptop-only temporary firewall rule are removed after the experiment.

Raw frame observations are saved locally in `matrix-optical-480p-720p.json` and `matrix-optical-240p-repeat-480p.json`. `results-summary.json` contains the publishable configurations, metrics, errors and summaries, with per-frame arrays omitted. `repair-findings.md` records issues before repair.
