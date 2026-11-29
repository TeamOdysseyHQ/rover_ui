# Camera benchmark findings, 9 October 2026

Recorded before experiments or camera changes.

The user reports that camera playback fails on their laptop while other clients work. The cause is not established yet. Browser reachability, origin security, decoding, transport selection, and camera ownership need separate checks.

The current deployment has not yet been inspected in this benchmark pass. Device formats, effective capture rates, queue depths, transport bandwidth, and browser rendering delay must be measured before choosing a default. The selection order is latency, achieved speed, then quality.

Capture-to-client timing needs a capture timestamp and clock-offset calibration with an uncertainty estimate. Transport RTT is not end-to-end video latency. Optical glass-to-glass latency needs a changing visual reference in the camera view and a visible client display; without that setup it remains unmeasured.

Only one timed capture experiment should run at a time. Camera start/stop windows are coordinated with the main agent. No rover movement, deployment restart, or service restart is part of these experiments.

An initial matrix exposed two benchmark-harness defects before results were accepted: mutating original run objects after handing them to Svelte state left rendered/exported snapshots stale; and the deployed camera manager lacks capture/release locking, which can race teardown. The harness now snapshots plain raw records and the isolated server serializes capture/release per camera. The working API is not replaced. Initial incomplete runs are not used to select a winner.

## Experiment checklist

- Read current service configuration and camera interfaces.
- Read camera-supported resolutions, formats, and frame rates without opening capture.
- Record current HTTP/WebSocket/WebRTC modes and GStreamer availability.
- Collect repeatable transport samples and browser decode/presentation samples.
- Measure new GStreamer variants after they are available, using the same camera and scene.
- Record unavailable modes as unavailable, with their actual failure.
- Keep raw observations and explain measurement boundaries and uncertainty.
