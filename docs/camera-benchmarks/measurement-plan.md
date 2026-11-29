# Camera experiment plan

Priority: optical p95 latency, then fresh delivered FPS, then image fidelity. Compare each transport at the same capture size/format/requested rate before choosing a default. A higher observed display-sampling rate is not a higher camera frame rate.

The camera-only test server runs on 192.168.1.3:6768 outside the deployed repository. The working API on 6767 is not restarted. The rover firewall denies incoming TCP 6768 by default; a temporary rule permits only operator 192.168.1.54 to rover 192.168.1.3:6768. Remove that exact rule and the isolated test process after experiments. Do not change existing UDP/firewall settings.

Matrix: V4L2 and native GStreamer capture, MJPG 30 FPS requested, 640×480 and 1280×720, each through MJPEG, WebSocket JPEG and production adaptive WebRTC. Capture is exclusive across runs; control/ROS traffic is not exercised.

The optical reference has a 16-bit laptop epoch counter in 10 ms units, CRC8 and an inverse row, a 30-second maximum accepted age, and four green alignment corners. It updates every 50 ms to tolerate exposure and rolling shutter. The receiving benchmark may be a different browser window on the same laptop. Invalid or repeated optical counters do not become fresh latency samples. A planar homography corrects perspective. Screen-to-browser presentation estimates include the optical/capture path, but physical panel scanout is not instrumented; allow 10 ms timestamp quantization plus source and receiver refresh-period uncertainty. A missing/readability-failed reference must remain unmeasured. Optical freshness is capped at the 20 Hz reference rate and is not camera FPS.

The rover clock is about 43 seconds ahead of the laptop. Raw WebSocket clock subtraction is invalid. The transport-only CLI can calibrate it with SSH minimum-RTT estimates (about ±27 ms in the initial inventory); these send-to-receive values exclude capture/encoding and are not end-to-end latency.

Quality observations use delivered dimensions, format, bitrate, reference readability and browser decoder statistics. No SSIM/PSNR comparison is claimed without a controlled original-image reference. The camera's automatic exposure can reduce observed FPS; don't change exposure silently to manufacture a faster benchmark.
