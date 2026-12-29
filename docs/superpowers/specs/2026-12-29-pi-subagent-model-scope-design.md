# Design: restrict subagent model overrides with pi-subagents modelScope

Date: 2026-12-29
Status: design approved in chat; operator spec review and commit permission pending

## 1. Purpose and scope

Prevent an agent from selecting an unapproved model for a subagent dispatch, in
particular an `opencode-go` model that is not declared by this repository's
model and routing configuration.

Use the native `pi-subagents` model-scope enforcement already shipped in the
pinned `pi-subagents@0.76.0` package. Do not build a custom dispatch wrapper or
a new extension for this policy.

This change is limited to reviewer dispatches initially. It does not change the
parent session's model, the model catalog, the global `AGENTS.md`, or any live
host configuration.

## 2. Evidence and decisions

### D1 — use native modelScope

`pi-subagents` documents `subagents.modelScope` with:

- `enforce: true` to activate scope enforcement;
- `strict: true` to reject out-of-scope resolved models, including inherited
  ones when they are outside the allowlist;
- global and per-agent `allow` lists;
- rejection of explicit per-run `model` overrides before child startup.

The package is already pinned in `modules/home-manager/pi/default.nix` as
`npm:pi-subagents@0.76.0`. A custom wrapper would duplicate this behavior and
add another trusted-code and testing surface.

### D2 — reviewer-only initial policy

Add this block to the existing `piSettings` attrset in
`modules/home-manager/pi/default.nix`:

```nix
subagents = {
  modelScope = {
    enforce = true;
    strict = true;
    agents.reviewer.allow = [ "inherit" ];
  };
};
```

With only an agent-specific allowlist, the policy applies to `reviewer` and
leaves other agent names unchanged. A reviewer launch that supplies an explicit
`model` is rejected unless that model is allowed. Omitting `model` preserves the
normal inherited-model behavior.

Activation must replace the complete declared `subagents.modelScope` subtree
when merging the declared settings with the existing writable `settings.json`.
The existing recursive merge must not leave a legacy global `allow` list or
other old scope rules in the effective configuration when a declared scope
exists; unrelated settings remain preserved. If no declared scope exists,
activation leaves the existing settings unchanged.

### D3 — meaning of `inherit`

`inherit` means the current parent session model at launch time. It prevents an
independent reviewer-model override; it does **not** prove that the parent model
is local. If the parent is already using a remote model, the reviewer inherits
that remote model.

A local-only reviewer policy would instead require the exact allowlist entry
`llm01-halogen/halogen-current` (or another operator-approved local ID). That
stronger policy is not part of this approved design and must be chosen
explicitly rather than inferred.

### D4 — no other configuration changes

The activation-merge adjustment in D2 is part of this change; no other
configuration changes are authorized. Do not add a dispatch wrapper, edit
`modules/home-manager/pi/AGENTS.md`, change
`piZdrRemoteModels`, change `piScopedRemoteModels`, or alter the parent default
`llm01-halogen/halogen-current`. No push, PR, merge, Nix switch, or live model
change is authorized by this spec.

## 3. Files changed

| File | Change |
| --- | --- |
| `modules/home-manager/pi/default.nix` | Add the reviewer-only `subagents.modelScope` block to `piSettings` and replace the existing scope subtree during activation merge. |
| `scripts/pi-subagent-model-scope-tests.mjs` | New focused regression test for allowed inheritance and rejected explicit overrides. |
| `scripts/pi-subagent-model-scope-tests.sh` | New test entry point that resolves the pinned pi-subagents runtime and runs the test with Bun. |
| `.github/workflows/verify.yml` | Run the new model-scope regression test in the existing `pi-guard` CI job with the pinned runtime. |
| `docs/superpowers/plans/2026-12-29-pi-subagent-model-scope-implementation.md` | Implementation plan for the policy, regression tests, CI wiring, and verification. |
| `docs/superpowers/specs/2026-12-29-pi-subagent-model-scope-design.md` | This design record. |

## 4. Verification

1. Write the regression test to assert that an explicit
   `opencode-go/qwen3.8-max` reviewer override is rejected. Run it before the
   implementation and confirm it fails because the override is currently
   accepted; after the policy is added, the same test must pass. The test must
   also prove that an inherited reviewer launch remains allowed.
2. Run `scripts/pi-secret-guard-tests.sh`; the baseline at the 2026-12-29 #265
   merge is 444 secret-guard tests plus 20 commit-guard tests, all passing.
3. Run the new model-scope test entry point and confirm both positive and
   negative cases pass.
4. Evaluate or render the pi settings with Nix and run the regression test with
   a fixture containing a legacy global scope. Confirm the effective merged JSON
   contains exactly the reviewer-scoped `modelScope` block and no global model
   override, while unrelated settings remain preserved.
5. Review the final diff for unintended changes to model catalogs, secret
   routing, global instructions, or live deployment files.

Live acceptance requires separate approval: reload pi in a test session and
verify that a reviewer launch with an explicit unapproved model is rejected
before spawn, while an inherited launch succeeds. No live reload is included in
this spec.

## 5. Approval boundary

This spec records the approved design only. Implementation requires the
subsequent implementation-plan review and execution approval. The repository's
rule against committing without explicit permission also applies; no commit is
authorized by this spec.
