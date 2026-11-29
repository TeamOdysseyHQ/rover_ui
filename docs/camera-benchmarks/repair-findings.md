# Camera findings recorded before final repairs

- The benchmark changes the shared API URL while testing WebSocket. After its isolated server is removed, the dashboard would point at the closed test port. Use an explicit stream URL without changing dashboard settings.
- WebSocket header timestamps come from the rover clock after JPEG encoding. The rover clock was about 43.5 seconds ahead. Calling their difference camera latency, or displaying zero after ignoring negative values, is misleading.
- Every 480p/720p transport/backend combination completed with optical samples. A later 240p/repeat matrix lost browser HTTP access during the GStreamer cases. SSH and both APIs remained healthy afterward; the cause is unresolved. Preserve failed cases rather than count them as successful low-latency measurements.
- The operator browser's original failure has not been reproduced. The receiving Chromium browser played all transports; Firefox inspection approval timed out. The repaired client now separates signaling, transport, playback and first-frame failures.

Use the confirmed 640×480 WebSocket profile by default. The 240p improvement in the repeat was only 2.5 ms at the median, below the optical instrument's refresh/quantization uncertainty; retain 480p detail. Keep GStreamer selectable after capability discovery. Do not force it onto the running rover service while the new failure remains unexplained.
