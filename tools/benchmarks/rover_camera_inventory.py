"""Read-only camera inventory and SSH clock-offset calibration.

Requires paramiko. Password is requested without echo and never written.
The pinned host fingerprint is required. Does not start capture or services.
"""

import argparse
import base64
import getpass
import hashlib
import json
import time
from pathlib import Path

import paramiko


CHECKS = {
    "identity": "hostname; uname -a; date --iso-8601=seconds; lscpu | head -25",
    "camera_devices": "ls -l /dev/video* /dev/v4l/by-id/* 2>/dev/null; lsusb; command -v v4l2-ctl; v4l2-ctl --list-devices; v4l2-ctl -d /dev/video0 --all; v4l2-ctl -d /dev/video0 --list-formats-ext",
    "capture_owners": "fuser /dev/video0 2>/dev/null; systemctl show uv.service -p ExecStart -p WorkingDirectory -p User -p ActiveState; ss -lntup | head -30",
    "gstreamer": "command -v gst-launch-1.0; gst-launch-1.0 --version; command -v gst-inspect-1.0; for p in v4l2src jpegdec jpegenc appsink appsrc x264enc openh264enc vaapih264enc webrtcbin rtph264pay; do gst-inspect-1.0 $p 2>/dev/null | head -6; done; python3 -c 'import gi; gi.require_version(\"Gst\", \"1.0\"); from gi.repository import Gst; Gst.init(None); print(Gst.version_string())'",
    "repository": "find /home/administratror/Projects -maxdepth 3 -type f \\( -name '*camera*py' -o -name '*webrtc*py' -o -name '*stream*py' \\) 2>/dev/null; git -C /home/administratror/Projects/RoverAPI_Endpoint status --short",
}


class PinnedKey(paramiko.MissingHostKeyPolicy):
    def __init__(self, expected):
        self.expected = expected

    def missing_host_key(self, client, hostname, key):
        actual = "SHA256:" + base64.b64encode(hashlib.sha256(key.asbytes()).digest()).decode().rstrip("=")
        if actual != self.expected:
            raise paramiko.SSHException("Host key fingerprint mismatch")


def command(client, text, timeout=20):
    _, stdout, stderr = client.exec_command(text, timeout=timeout)
    return {"command": text, "stdout": stdout.read().decode(errors="replace"),
            "stderr": stderr.read().decode(errors="replace"),
            "exit_code": stdout.channel.recv_exit_status()}


def calibrate(client, count=12):
    """Remote wall clock minus local wall clock, midpoint estimate.

    Half RTT bounds asymmetric delay; process scheduling is included. This
    measurement does not itself provide a camera capture timestamp.
    """
    samples = []
    for _ in range(count):
        before = time.time_ns()
        response = command(client, "date +%s%N")
        after = time.time_ns()
        remote = int(response["stdout"].strip())
        samples.append({"local_send_ns": before, "remote_ns": remote,
                        "local_receive_ns": after, "rtt_ms": (after - before) / 1e6,
                        "remote_minus_local_ms": (remote - (before + after) / 2) / 1e6,
                        "uncertainty_ms": (after - before) / 2e6})
    best = min(samples, key=lambda sample: sample["rtt_ms"])
    return {"method": "SSH remote date / local midpoint; minimum RTT selected",
            "estimate": best, "samples": samples}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="192.168.1.3")
    parser.add_argument("--user", default="administratror")
    parser.add_argument("--fingerprint", required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--checks", nargs="+", choices=CHECKS, default=list(CHECKS))
    parser.add_argument("--clock-samples", type=int, default=12)
    args = parser.parse_args()
    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(PinnedKey(args.fingerprint))
    password = getpass.getpass("Rover SSH password: ")
    output = {"host": args.host, "recorded_local_epoch_ns": time.time_ns(), "checks": {}}
    try:
        client.connect(args.host, username=args.user, password=password, timeout=8,
                       auth_timeout=8, banner_timeout=8, allow_agent=False, look_for_keys=False)
        password = None
        for name in args.checks:
            output["checks"][name] = command(client, CHECKS[name])
            print(f"Collected {name}", flush=True)
        output["clock"] = calibrate(client, args.clock_samples)
    finally:
        client.close()
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(output, indent=2) + "\n", encoding="utf-8")
    print(f"Saved {args.output}")


if __name__ == "__main__":
    main()
