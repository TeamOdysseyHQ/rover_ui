# Laptop camera diagnosis — 9 October 2026

The rover API is reachable from this Windows laptop. The reported browser-only camera failure has not yet been reproduced in the user's browser, so its cause remains unconfirmed. This audit records observations before any browser, firewall, or routing changes.

## Confirmed evidence

| Check | Result |
| --- | --- |
| Laptop Ethernet | `192.168.1.54/24`, Realtek PCIe GbE; direct `192.168.1.0/24` route selects Ethernet for the rover. |
| Laptop Wi-Fi | `172.29.29.139/19`; both default routes have metric 35. The more specific Ethernet LAN route still selects the rover link. |
| API camera status | `GET http://192.168.1.3:6767/api/nav/cameras/status` returned HTTP 200. At 15:27 IST, `science` was active at 1280×720, requested 30 FPS. |
| Offer preflight | `OPTIONS /api/nav/cameras/science/webrtc/offer` returned HTTP 200 and allowed POST/content-type for `http://127.0.0.1:5173` and `http://localhost:5173`. |
| HTTPS-origin preflight | The API accepted the test origin `https://rover-ui.example`. CORS acceptance does not overcome browser mixed-content blocking. |
| Private-network preflight | A request carrying `Access-Control-Request-Private-Network: true` received no `Access-Control-Allow-Private-Network` header. This is a compatibility observation, not proof of the user's failure. |
| Windows firewall | Domain, Private, and Public profiles were enabled with BlockInbound/AllowOutbound policy. Ethernet and Wi-Fi were classified Public. Enabled inbound Allow rules for Firefox and Codex covered Public as well as Private. No browser-specific block was found in that targeted rule inventory. |
| Browser process | Firefox was running. No running full Chrome or Edge browser was found. A process name does not identify the browser the user used for the failing stream. |
| Browser automation | Only Codex's in-app browser and MCP Apps were exposed. The user's Firefox session was not available to inspect through the connected browser surface. |

The first HTTP probes failed within the restricted tool sandbox, then succeeded outside it. Those sandbox failures must not be presented as rover network failures. Restricted Windows CIM queries likewise failed; the read-only firewall check succeeded outside the sandbox.

## Narrow checks still required

1. Record the exact failing browser, dashboard URL, selected mode, and displayed error. If the dashboard is HTTPS and the API is HTTP, the browser can block camera negotiation and WebSocket traffic before it reaches the rover. [Mozilla's mixed-content documentation](https://support.mozilla.org/en-US/kb/mixed-content-blocking-firefox) describes this behavior. Use a correctly served local dashboard or an authenticated HTTPS path rather than disabling browser protection.
2. Separate signaling from media. A successful offer POST followed by failed ICE indicates a transport/candidate problem; a failed POST indicates HTTP/browser access. For Firefox, `about:webrtc` exposes SDP, ICE candidates, selected pairs, and RTP statistics. [Firefox's debugging guide](https://firefox-source-docs.mozilla.org/contributing/debugging/debugging_webrtc_calls.html) explains the available evidence.
3. If ICE connects and bytes arrive but decoded frames remain zero, inspect the negotiated codec and decoder error. Keep a VP8 compatibility path when evaluating GStreamer H.264. Firefox uses its GMP framework for WebRTC H.264, while VP8 is always available according to the [Firefox guide](https://firefox-source-docs.mozilla.org/contributing/debugging/debugging_webrtc_calls.html). [MDN's codec guide](https://developer.mozilla.org/en-US/docs/Web/Media/Guides/Formats/WebRTC_codecs) lists the required codec profiles.
4. If frames decode but the player remains blank, record `paused`, `readyState`, `videoWidth`, `videoHeight`, and a rejected `play()` promise. Current video elements are muted with autoplay and playsinline; this rules out an obvious missing muted attribute, but does not prove playback started in the failing browser.

## Confirmed UI diagnostic gap before repair

The WebRTC client previously treated a connected ICE/DTLS transport as success even when no frame reached the video element. It attached `srcObject` without explicitly observing `play()` failure and exposed no connection-stage error, negotiated codec, or selected candidate pair. This hid the difference between an HTTP request failure, a transport failure, a decoder failure, and a player failure. The repair will add a bounded first-frame check and observable playback errors without changing browser security settings.

## Changes made by this audit

The initial read-only audit changed no settings. The subsequent camera experiment played all transports in Codex's Chromium browser; WebRTC selected direct LAN UDP, negotiated VP8 and delivered decoded frames. The reference pattern was displayed in Firefox, but native Firefox inspection approval timed out, so the reported original playback failure remains unconfirmed.

The client repair explicitly starts playback, waits for the first presented frame and identifies signaling, transport, playback and first-frame errors. It exposes negotiated codec and selected candidate metrics. Regression tests cover blocked playback and a connected transport with no presented frame. No browser preferences, NIC routes or Windows firewall settings were changed. The isolated rover test server's temporary laptop-only rule is removed after benchmarking. See RESULTS.md for measured performance and a separate unresolved browser HTTP failure during the repeat.
