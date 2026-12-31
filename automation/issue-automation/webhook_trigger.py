#!/usr/bin/env python3
"""Send a signed schedule event to a Hermes webhook.

Configuration is supplied by environment variables so the CronJob can read
both the URL and secret from a Kubernetes Secret:

  HERMES_WEBHOOK_URL    HTTPS endpoint returned by ``hermes webhook subscribe``
  HERMES_WEBHOOK_SECRET HMAC secret for that subscription
  MODE                  triage or implement
  RUN_ID                optional stable identifier for this pod/run
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import sys
import urllib.error
import urllib.request
from typing import Any

MODES = {"triage", "implement"}


def build_payload(mode: str, run_id: str | None = None) -> dict[str, Any]:
    if mode not in MODES:
        raise ValueError(f"MODE must be one of {sorted(MODES)}")
    payload: dict[str, Any] = {
        "source": "kubernetes-cronjob",
        "mode": mode,
    }
    if run_id:
        payload["run_id"] = run_id
    return payload


def signature(payload: bytes, secret: str) -> str:
    digest = hmac.new(secret.encode(), payload, hashlib.sha256).hexdigest()
    return f"sha256={digest}"


def send(url: str, secret: str, payload: dict[str, Any], timeout: int = 30) -> int:
    body = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
    request = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "X-Hub-Event": "schedule",
            "X-Hub-Signature-256": signature(body, secret),
            "User-Agent": "nixos-issue-automation/1.0",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status
    except urllib.error.HTTPError as error:
        # Do not include the response body: webhook responses may contain
        # information that should not be copied into CI logs.
        raise RuntimeError(f"webhook returned HTTP {error.code}") from error


def main() -> int:
    url = os.environ.get("HERMES_WEBHOOK_URL", "")
    secret = os.environ.get("HERMES_WEBHOOK_SECRET", "")
    mode = os.environ.get("MODE", "")
    if not url.startswith("https://"):
        raise ValueError("HERMES_WEBHOOK_URL must be an HTTPS URL")
    if not secret:
        raise ValueError("HERMES_WEBHOOK_SECRET is required")
    payload = build_payload(mode, os.environ.get("RUN_ID"))
    status = send(url, secret, payload)
    print(f"webhook accepted mode={mode} status={status}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (ValueError, RuntimeError, urllib.error.URLError) as error:
        print(f"error: {error}", file=sys.stderr)
        raise SystemExit(1)
