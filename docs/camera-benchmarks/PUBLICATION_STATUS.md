# Camera follow-up publication status

The final local UI passed 130 tests and the production build. Live verification on the main API showed the science camera at 640×480, WebSocket, 30 FPS and about 9 Mbps. The main API and ROS remained healthy. The isolated test server is closed and its temporary firewall rule was deleted successfully.

Csral AI rejected both signed commit attempts with `operation_failed`. Its publication lookup reports `retry_same_request`, with no commit SHA. The existing draft PR #4 branch still points at `cbf88c51e75ad67f7e0c940d99491a0b0dab67df`; this camera follow-up has not been pushed. The exact request, including UUID `5908dc45-0696-47b8-958e-36b8f3c9fb89`, is preserved in ignored `docs/publication/camera-followup.request.json`. Inspect its publication state and branch before retrying the identical request.

The session's write grant covers TeamOdysseyHQ/rover_ui only. The native GStreamer adapter and its camera integration are tested in the separate RoverAPI_Endpoint workspace. `docs/camera-gstreamer.patch` there records their delta against the earlier audited camera candidate. It is not a patch against an independently verified current remote branch. Publish it only after inspecting that repository's current base and obtaining its native write grant. The running main API still uses V4L2; GStreamer remains unavailable in the production selector until its backend integration is deployed. No unsigned or personal-identity fallback was used.

The original Firefox-only failure and the repeat's browser HTTP failure remain unresolved. All completed optical measurements and the failed cases are preserved in the local reports.
