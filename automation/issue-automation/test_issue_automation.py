from __future__ import annotations

import hashlib
import hmac
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).parent))

from policy import (  # noqa: E402
    APPROVAL_LABEL,
    approval_is_valid,
    is_triage_pending,
    select_implementation_candidate,
)
from webhook_trigger import build_payload, send, signature  # noqa: E402


def make_issue(number: int, labels: list[str], created_at: str) -> dict:
    return {
        "number": number,
        "created_at": created_at,
        "labels": [{"name": label} for label in labels],
    }


def label_event(action: str, actor: str) -> dict:
    return {
        "event": action,
        "label": {"name": APPROVAL_LABEL},
        "actor": {"login": actor},
    }


class PolicyTests(unittest.TestCase):
    def test_triage_pending_skips_prs_and_completed_issues(self) -> None:
        pending = make_issue(1, [], "2026-01-01T00:00:00Z")
        done = make_issue(2, ["triage:done"], "2026-01-01T00:00:00Z")
        clarification = make_issue(
            3, ["triage:needs-clarification"], "2026-01-01T00:00:00Z"
        )
        pr = make_issue(4, [], "2026-01-01T00:00:00Z")
        pr["pull_request"] = {"url": "https://example.invalid/pr/4"}

        self.assertTrue(is_triage_pending(pending))
        self.assertFalse(is_triage_pending(done))
        self.assertFalse(is_triage_pending(clarification))
        self.assertFalse(is_triage_pending(pr))

    def test_selection_uses_priority_effort_age_then_number(self) -> None:
        issues = [
            make_issue(1, ["triage:done", "automation:ready", "priority:P1", "effort:XS"], "2026-01-01T00:00:00Z"),
            make_issue(2, ["triage:done", "automation:ready", "priority:P0", "effort:L"], "2026-01-01T00:00:00Z"),
            make_issue(3, ["triage:done", "automation:ready", "priority:P0", "effort:XS"], "2026-01-02T00:00:00Z"),
            make_issue(4, ["triage:done", "automation:ready", "priority:P0", "effort:XS"], "2026-01-01T00:00:00Z"),
        ]

        selected = select_implementation_candidate(issues)
        self.assertIsNotNone(selected)
        self.assertEqual(selected["number"], 4)

    def test_selection_skips_blocked_in_progress_and_unapproved_waiting(self) -> None:
        base = ["triage:done", "automation:ready", "priority:P0", "effort:XS"]
        issues = [
            make_issue(1, base + ["automation:in-progress"], "2026-01-01T00:00:00Z"),
            make_issue(2, base + ["automation:blocked"], "2026-01-01T00:00:00Z"),
            make_issue(3, base + ["automation:awaiting-approval"], "2026-01-01T00:00:00Z"),
            make_issue(4, ["automation:ready", "priority:P0"], "2026-01-01T00:00:00Z"),
        ]
        self.assertIsNone(select_implementation_candidate(issues))

    def test_approved_issue_can_leave_awaiting_approval(self) -> None:
        issue = make_issue(
            1,
            [
                "triage:done",
                "automation:ready",
                "automation:awaiting-approval",
                APPROVAL_LABEL,
                "priority:P0",
                "effort:XS",
            ],
            "2026-01-01T00:00:00Z",
        )
        self.assertEqual(
            select_implementation_candidate([issue], approval_check=lambda _: True)["number"],
            1,
        )

    def test_unvalidated_approval_alone_is_not_eligible(self) -> None:
        issue = make_issue(
            1,
            ["triage:done", APPROVAL_LABEL, "priority:P0", "effort:XS"],
            "2026-01-01T00:00:00Z",
        )
        self.assertIsNone(select_implementation_candidate([issue]))
        self.assertIsNone(select_implementation_candidate([issue], approval_check=lambda _: False))

    def test_approval_requires_allowlisted_maintainer(self) -> None:
        issue = make_issue(1, [APPROVAL_LABEL], "2026-01-01T00:00:00Z")
        maintainers = {"javierarrieta"}

        self.assertFalse(
            approval_is_valid(issue, [label_event("labeled", "random-user")], maintainers)
        )
        self.assertTrue(
            approval_is_valid(issue, [label_event("labeled", "javierarrieta")], maintainers)
        )

    def test_latest_approval_event_wins(self) -> None:
        issue = make_issue(1, [APPROVAL_LABEL], "2026-01-01T00:00:00Z")
        timeline = [
            label_event("labeled", "javierarrieta"),
            label_event("unlabeled", "javierarrieta"),
            label_event("labeled", "random-user"),
        ]
        self.assertFalse(approval_is_valid(issue, timeline, {"javierarrieta"}))

        issue["labels"] = []
        self.assertFalse(
            approval_is_valid(issue, [label_event("labeled", "javierarrieta")], {"javierarrieta"})
        )


class _FakeResponse:
    status = 202

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


class WebhookTriggerTests(unittest.TestCase):
    def test_payload_modes_and_signature(self) -> None:
        self.assertEqual(
            build_payload("triage", "job-123"),
            {"source": "kubernetes-cronjob", "mode": "triage", "run_id": "job-123"},
        )
        with self.assertRaises(ValueError):
            build_payload("merge")

        body = b'{"mode":"triage"}'
        expected = hmac.new(b"secret", body, hashlib.sha256).hexdigest()
        self.assertEqual(signature(body, "secret"), f"sha256={expected}")

    def test_send_posts_json_with_hmac_header(self) -> None:
        with patch("urllib.request.urlopen", return_value=_FakeResponse()) as urlopen:
            status = send("https://hermes.example.invalid/hook", "secret", {"mode": "triage"})

        self.assertEqual(status, 202)
        request = urlopen.call_args.args[0]
        body = request.data
        self.assertEqual(json.loads(body), {"mode": "triage"})
        self.assertEqual(
            request.get_header("X-hub-signature-256"), signature(body, "secret")
        )
        self.assertEqual(request.get_header("Content-type"), "application/json")


if __name__ == "__main__":
    unittest.main()
