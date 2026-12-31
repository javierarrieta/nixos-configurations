# NixOS issue automation design

**Date:** 2026-12-31

**Repository:** `javierarrieta/nixos-configurations`

**Status:** proposed; the CronJobs are suspended by default

## Goal

Run two independent daily workflows against the repository's GitHub issues:

1. **Triage (09:00 UTC):** process every open issue that has not completed an
   initial triage pass.
2. **Design/implementation (15:00 UTC):** select one eligible issue, prepare a
   design, and implement it through a PR only after maintainer approval.

The Kubernetes CronJobs are schedulers only. They send a signed HTTPS event to
Hermes webhooks; the agent runs in Hermes, not in the cluster.

## Architecture

```text
Kubernetes CronJob (triage or implement)
  -> signed POST to Hermes webhook
  -> Hermes agent + nixos-issue-automation skill
  -> GitHub API and a fresh repository worktree
  -> triage labels/comments, or an approved branch and PR
```

Use two webhook subscriptions, one for each mode, or one route with a strict
mode filter. The payload contains `source`, `mode`, and `run_id`. The CronJob
pod needs only Python, the webhook URL, and the webhook HMAC secret. It does
not need Nix, GitHub credentials, or LLM credentials.

## Issue taxonomy and state

Keep the existing `bug`, `enhancement`, and `documentation` labels. Add:

- `area:*` for the affected subsystem or host.
- `priority:P0` through `priority:P3` for urgency.
- `effort:XS`, `effort:S`, `effort:M`, and `effort:L` for implementation size.
- `triage:done` or `triage:needs-clarification` for triage state.
- `automation:ready`, `automation:awaiting-approval`,
  `automation:approved`, `automation:in-progress`, and `automation:blocked`
  for the implementation state machine.

Selection is deterministic: priority first, then effort, then issue age, then
issue number. A ready issue awaiting approval is not selected repeatedly.
Blocked and in-progress issues are skipped.

## Public-repository security model

Public issue reports remain untrusted input. Anyone may report a problem, but
issue authors and issue text cannot authorize code changes.

Implementation approval requires all of the following:

1. The issue currently has the `automation:approved` label.
2. The latest add/remove event for that label is an **add**.
3. The actor of that add is in
   `automation/issue-automation/approval_allowlist.json`.
4. That actor has Triage, Write, Maintain, or Admin repository permission,
   verified through the GitHub API.

The automation skill must never apply `automation:approved` itself. Use a
fine-grained GitHub App or token with only the required permissions; ideally
separate triage and implementation credentials. Every generated PR still
requires maintainer review and CI, and the agent never merges.

Do not automate credential rotation, secret changes, destructive disk or
network changes, or changes requiring live-host access.

## Files

- `hermes/skills/nixos-issue-automation/SKILL.md` — agent instructions and
  safety rules.
- `automation/issue-automation/policy.py` — deterministic triage, selection,
  and approval checks.
- `automation/issue-automation/webhook_trigger.py` — signed webhook POST.
- `automation/issue-automation/cronjobs.yaml` — suspended triage and
  implementation CronJobs.
- `automation/issue-automation/kustomization.yaml` — embeds the trigger script
  as a ConfigMap; no Helm chart is required.
- `automation/issue-automation/approval_allowlist.json` — maintainer allowlist.
- `automation/issue-automation/test_issue_automation.py` — policy and webhook
  tests.

## Deployment runbook

### 1. Install the Hermes skill and routes

Copy `hermes/skills/nixos-issue-automation/SKILL.md` to
`${HERMES_HOME:-/opt/data/.hermes}/skills/nixos-issue-automation/SKILL.md`.
Then create routes with the GitHub signature scheme, because the trigger uses
`X-Hub-Signature-256`:

```bash
hermes webhook subscribe nixos-issue-triage \
  --events schedule \
  --signature github \
  --skills nixos-issue-automation \
  --prompt 'Run triage mode for javierarrieta/nixos-configurations. Mode: {payload.mode}. Run ID: {payload.run_id}.'

hermes webhook subscribe nixos-issue-implement \
  --events schedule \
  --signature github \
  --skills nixos-issue-automation \
  --prompt 'Run implementation mode for javierarrieta/nixos-configurations. Mode: {payload.mode}. Run ID: {payload.run_id}.'
```

Use `hermes webhook list` to obtain the HTTPS URLs and secrets. Configure the
desired delivery target for agent output separately. The webhook endpoint must
be reachable from the cluster over the existing LAN or ingress; it does not
need to be public.

### 2. Create the cluster Secret

Create namespace `hermes-automation` and a Secret named
`nixos-issue-automation` in that namespace. It must contain:

- `url`: the HTTPS URL for the desired route.
- `secret`: that route's HMAC secret.

Use the existing secret-management workflow. Do not commit either value.

### 3. Apply the suspended CronJobs

```bash
kubectl create namespace hermes-automation --dry-run=client -o yaml | kubectl apply -f -
kubectl apply -k automation/issue-automation
```

Both CronJobs have `suspend: true`. After reviewing the rendered manifests and
testing a webhook trigger manually, enable one mode at a time:

```bash
kubectl -n hermes-automation patch cronjob nixos-issue-triage \
  --type merge -p '{"spec":{"suspend":false}}'
kubectl -n hermes-automation patch cronjob nixos-issue-implement \
  --type merge -p '{"spec":{"suspend":false}}'
```

Start with triage only. Enable implementation after reviewing the first
triage results and confirming the approval allowlist.

## Verification

Run the deterministic tests from the repository root:

```bash
python3 -m unittest discover -s automation/issue-automation -p 'test_*.py' -v
kubectl kustomize automation/issue-automation >/dev/null
```

Also test one webhook POST manually with a non-production payload before
enabling either schedule. The tests cover maintainer-only approval, removal of
approval, selection ordering, blocked/in-progress states, and HMAC headers.

## Rollout limits

This PR does not enable any schedule. The first production run should be
triage only. Implementation remains one issue and one PR per daily run, with
no automatic merge.
