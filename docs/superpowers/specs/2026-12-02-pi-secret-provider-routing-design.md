# Provider-Aware Secret Routing for pi

**Date:** 2026-12-02
**Updated:** 2026-12-06 -- issue #204's remaining half landed: taint attribution and
the operator clear (F3, §9 bullet 9) and the `external-auth` probe decision (F2, §9
bullet 5). §12 records both as closed.
**Status:** Implemented in PR #199. Revised the same day after a Goldfish review
(`../evidence/2026-12-02-pi-secret-provider-routing-review.md`) found five statements in
the first version that were simply false, and three ways the gate failed open. §12
records what changed, what was rejected, and why. The first follow-up it named -- gating
`grep` -- is now in place; see §9 bullet 1.

## 1. Problem

pi sends the entire conversation to whichever model is selected. Tool results are part
of that conversation, so any secret an agent read — a decrypted SOPS file,
`~/.ssh/id_ed25519`, the output of `printenv` — is in the context of every later
request.

Nothing in pi treats the model switch as a data-boundary event. `model_select` is a
notification, and pi's own `docs/security.md` is explicit that watching the transcript
does not create a security boundary: safety comes from limiting what the process can
reach. This design works inside that limitation rather than pretending to escape it.

The remote provider in use is `opencode-go`, whose catalog makes a single policy
decision insufficient. Measured 2026-12-02 with `pi --list-models opencode`: the same
list that contains `kimi-k3` and `glm-5.3` also contains `claude-haiku-5-5`,
`gpt-6-luna`, `gemini-4-argon` and `grok-4.7`. One provider name covers both retention
classes, so choosing a provider cannot express the policy.

Two things were missing:

1. no statement of which remote models are acceptable at all, and
2. no gate that stops a session's secret material from crossing from a self-hosted
   provider to a remote one.

The first is delivered as a scope (§4 decision 4). The second is what the extension
enforces.

## 2. Goals

- **G1 — declared scope.** The remote models offered by pi are limited to the endpoints
  the operator treats as zero-data-retention. This is a narrowing of the picker and the
  cycling list, not a boundary; §4 decision 4 states exactly what enforces it (nothing).
- **G2 — no crossing.** A secret read under a self-hosted provider cannot reach a
  remote provider's context in the same session. The switch is refused and reverted,
  and the operator is told what to do.

**Constraints.** Both properties hold on every host that runs pi, from one declaration,
and survive a Nix switch. Nothing that makes them work may live in `~/.pi/agent` as
state Nix did not generate.

## 2a. Non-goals

- **Not a security boundary against a hostile model or a malicious extension.**
  Extensions run in-process with the agent's own OS permissions; pi's `docs/security.md`
  says so directly, and names container or VM isolation as the strongest practical
  option. §8 weighs that alternative.
- **No secret is managed here.** `OPENCODE_API_KEY` and `~/.pi/agent/auth.json` stay
  outside Nix and SOPS, as `modules/home-manager/pi/default.nix` already declares.
- **Outbound leakage to git is a different mechanism.** `pi-secret-guard` is installed
  in the same change (§6.3) but is not designed here.

## 3. Terms this document depends on

**provider.** A named entry in the `providers` map of `~/.pi/agent/models.json`. A model
reference is `provider/model`, and an `enabledModels` entry is either `provider/*` (every
model of that provider) or a full `provider/model`. Example: provider `llm01-halogen`,
model `halogen-flash`, giving the `enabledModels` entry `llm01-halogen/*`.

**`piModels`.** An attrset built inside `modules/home-manager/pi/default.nix` (a `let`,
not a public option) whose `providers` key holds every provider this flake declares. A
host adds to it through `pi.extraProviders` in its own `userOptions.nix`. It is rendered
to `~/.pi/agent/models.json` by the activation. Because it is not an option, it cannot be
read back with `nix eval`; the observable is the `pi-models.json` store path named in the
generation's `activate` script, and §10 measures through that.

**ZDR.** Zero-data-retention: the provider keeps no copy of the prompt and cannot be
compelled to produce one. Which `opencode-go` models qualify is the operator's
assertion, not something measured from the provider (§12).

**pruner.** The activation step in `modules/home-manager/pi/default.nix` that removes
files from `~/.pi/agent/extensions/` whose names are not in `piExtensionNames` or
`piExtensionDirNames`. A file missing from those lists is deleted on the next Nix switch,
which is why both lists are updated with the extension.

**drift.** Two copies of one fact disagreeing after one of them is edited. Avoiding it is
the reason the provider list is read rather than copied.

**Nix switch** means `home-manager switch` / `nixos-rebuild switch`. **Model switch**
means `/model`, `Ctrl+P`, or `pi.setModel()`. The document never uses "switch" alone.

References: pi 1.7.0 as shipped by nixos-unstable (`piPkg` in `flake.nix`); pi's
`docs/extensions.md`, `docs/security.md`, `docs/models.md`.

## 4. Design decisions

| # | Decision | Choice | Why not the alternative |
|---|---|---|---|
| 1 | What the gate is keyed on | **the provider of the running model** | Keying on the model id means a list that rots on every catalog refresh. Keying on "is the baseUrl private" misclassifies `llm01-halogen-public`, a self-hosted endpoint reached over the public internet. |
| 2 | Where the local list comes from | **`Object.keys(providers)` of the `models.json` home-manager already installs** | A generated `config.json` of our own (the first version) was a second artifact carrying a list the first artifact already contained, plus a directory entry, plus a fallback list to keep honest. Reading the file pi itself reads leaves one list in the system. |
| 3 | Remote-model scope | **`settings.enabledModels`, derived the same way** | Overriding the `opencode-go` provider in `models.json` to hide the non-ZDR half would mean redeclaring `baseUrl`, `api` and auth for a built-in provider pi already configures correctly. |
| 4 | What actually enforces G1 | **nothing, and this is stated rather than glossed** | `enabledModels` scopes startup selection and the `Ctrl+P` cycle; the `/model` picker can be toggled to `all` (`dist/modes/interactive/components/model-selector.js`, `scope = "scoped" \| "all"`), and pi appends to the list when a model is saved with `Ctrl+S`. The extension enforces G2 only — it never inspects a remote model id. Promoting the ZDR list into an enforced allowlist was considered and left to the operator, because a stale list would lock out the operator's own chosen models with no recourse. |
| 5 | Unknown provider | **treated as remote (fail closed)** | The failure mode of the opposite choice is a silent leak on the day someone adds a provider. |
| 6 | Tainted → model switch | **notify + revert**, target = `event.previousModel` else the model captured at taint time | `model_select` is notification-only; there is no `{ block: true }` to return. Reverting is the closest thing to a refusal pi offers. `previousModel` is documented as undefined on the first selection, and a resumed or forked session has none either, so a captured fallback is what makes the revert work in those cases. |
| 7 | Taint lifetime | **cleared on `startup` and `new`; re-derived on `reload`, `resume` and `fork`** | `session_start` fires for all five reasons and the last three carry the previous conversation. Clearing unconditionally — the first version's behaviour — let `/fork` or a resume produce an untainted session holding the secret. Re-derivation replays the transcript's recorded tool calls through the same matcher. |
| 8 | Which tools are gated | **`read`, `bash` and `grep`** | Those are the three that put file contents into context. `grep` needs a different rule from a path check, because a recursive search returns matching lines from files it never names (§9 bullet 1). `find` and `ls` are name-only and genuinely are not a content path. |
| 9 | Configuration file | **none** | Decision 2 removed the need. The extension reads one file that already exists. |
| 10 | How the extension finds it | **`$PI_CODING_AGENT_DIR` else `~/.pi/agent`** | It cannot resolve a path relative to itself: the extension is a symlink into the store, so `import.meta.url` points inside the store and finds nothing beside it. Same rule pi's own `getAgentDir()` uses. |

## 5. Architecture

```
                 tool_call(read | bash | grep)
                             |
                    matches a secret pattern?
                  yes                       no -> allow
                    |                    (ordinary work untouched)
             provider in localProviders?
              yes                    |            no (remote or unknown)
                |                             |
   taint the session              BLOCK { reason }
   remember the model
                |
   model_switch ->  tainted and target remote?
                      notify + revert to previousModel or the remembered model
                      (revert's own model_switch falls through the re-entrancy guard)
                      revert returned false -> second notify: do not send another message

   session_start(startup|new)   -> taint cleared
   session_start(reload|resume|fork) -> taint re-derived from the transcript
```

The provider classification has one source and one reader:

```
piModels.providers  --rendered-->  ~/.pi/agent/models.json  --read at session_start-->  guard
        |
        +--attrNames--> "${p}/*" --> settings.enabledModels  ++ piZdrRemoteModels
```

If `models.json` cannot be read, the set is empty: every provider is remote, every
secret read is blocked, and one error notify says so. A guard that cannot see its
configuration trusts nothing.

## 6. Components

### 6.1 `modules/home-manager/pi/extensions/sops-routing-guard.ts`

Module state: the provider set, the taint flag, the model captured at taint time, and a
re-entrancy flag for the revert.

Two regex tables drive the gate; they are normative in the source and not reproduced
here, because a second copy of a pattern list is a drift generator rather than
documentation. The classes they cover:

- **paths** — SSH and GnuPG directories, cloud SDK credential directories, `sops`'s age
  key, credential dotfiles, pi's own `auth.json`, the `/run/secrets` and `/run/agenix`
  mounts, dotenv files, private-key file extensions, age key files, and
  `secrets.dec.yaml` (the plaintext scratch file this repo's own SOPS workflow creates).
  Matching is component-based rather than home-anchored, so a project-local `.ssh/` is
  matched too.
- **commands** — `sops`/`age`/`gpg` decryption, environment dumps (`printenv`, bare
  `env`, `export -p`), the macOS keychain, `gh auth token`, Coder external auth,
  `kubectl get secret`, and `vault read`.

For `bash` the command is matched against the command table, then split on shell syntax
and each token tested as a path. The command table matches a stripped copy of the
command in which quoted **data** is blanked (`stripQuotedData`, §9 bullet 5), while the
path split uses the raw text, so a quoted path like `cat ".env"` still taints. The
split class does not break on `/`, so
`$HOME/.ssh/id_ed25519` arrives as the single token `HOME/.ssh/id_ed25519` — the `$` is
a separator, the slashes are not. The token still contains `.ssh/` and ends in
`id_ed25519`, so the anchored patterns hit without any component splitting.

Both tables overmatch in the cheap direction and undermatch in the expensive one; §9
names the consequences rather than claiming the tables are a classifier.

`grep` is gated on what the search can sweep up rather than on the path it was handed,
because its `path` argument is optional -- an omitted path means "search wherever pi was
started from". The rule: refuse if the search root matches the path table, or if the root
is a directory whose top level holds a secret-named file (each entry tested by its full
path, so table entries that name a file inside a directory -- `.aws/credentials`,
`.pi/agent/auth.json` -- catch a grep of the directory holding it); otherwise allow. The
root is symlink-resolved and both the link name and the target are matched, because pi
hands the root to ripgrep, which reads the target. A root that cannot be listed is
refused, failing closed; a root that does not exist is allowed through for grep to fail
on (on transcript replay an unresolvable root taints instead, failing closed). The sweep
check is one `readdir` of the search root, not a tree walk, and §9 bullet 1
states what that leaves open and what it costs.

The guard's path resolution deliberately mirrors pi's own: `normalizePath` plus the
lexical resolve in `dist/utils/paths.js` (unicode spaces, one leading `@`, `~`,
`file://`, then `path.resolve`, which collapses `..` without touching the filesystem). That
mirror is the coupling most likely to drift silently on a pi upgrade -- a change to pi's
resolution must be copied into `expandPath`.

The gated tool set is defined once, in a dispatcher that both the live `tool_call` handler
and the decision-7 transcript replay call, so a tool cannot be gated in one and left out
of the other. The replay is not a byte-copy of the live gate: for a recorded grep it fails
closed where the live gate allows -- an unresolvable recorded root taints -- and a recorded
relative root re-resolves against the current cwd at replay time, which §9 bullet 1 marks
**Accepted**.

The replay walks the raw transcript (`getEntries`), not the retained projection
(`buildContextEntries`): compaction removes summarized tool calls from the
projection, but the raw entries stay stored, and the summary itself may carry a
secret onward -- a replay that could no longer see a compacted-away read would let
the next `/model` switch ship that summary to a remote provider. The cost, taint
surviving compaction, lands only on sessions that actually read secrets (already
pinned to local models); a clean session compacts clean, which is why "taint on any
compaction" was rejected. An unreadable or misshapen transcript fails closed, the
same rule as an unresolvable recorded grep root. `getEntries` is what the flake's pin
ships (measured 2026-12-03: nixos-unstable `pi-coding-agent` 1.7.0, and
`ReadonlySessionManager` picks it), and a pi without it would take the fail-closed
branch -- every session tainted, which is annoying in the safe direction rather than
leaky. The compaction summarizer
(`compaction-summarizer.ts`) re-derives taint through this same function before
trying any remote summarizer, so neither path can be blinded by a compaction.

The summarizer never lets a tainted session fall through to Pi. Pi's default
summarizer uses the selected model, so falling through would be the summarizer
extension making the exact remote call it exists to refuse, and the guard cannot
cover that state: it refuses *switches* out of a tainted session, and a resume that
comes back tainted with a remote model already selected only produces a notification
(the status line reads "secrets in context + REMOTE model"). So the handler asks the
guard's `providerIsLocal` and, when the selected provider is not local, summarizes
with this host's local models itself -- halogen or omlx, whichever this host's
`models.json` declares; nothing is hardcoded, and the selected model is used when it
is already local. This is the remedy the earlier version only told the operator to
apply by hand ("switch to a local model and `/compact`") performed on the spot.

`cancel` is what is left when no local model answers, and it is the rule that makes
the rest of that branch safe. A candidate that is missing from the catalogue, has no
resolvable auth, throws, or hands back an empty summary has not summarized anything,
and returning `undefined` at that point hands the job to the selected remote model --
so a version of this change that only added a local candidate leaked exactly where it
was meant to protect. Two states cancel: a host whose `models.json` declares no local
provider (or cannot be read, which the notify distinguishes because the two need
different fixes), and a host that declares local models and gets no summary out of any
of them. In both the cost is a refused compaction -- an overflow-triggered one fails
and says so -- against the alternative of shipping the summary off the machine. A
throw out of the handler counts as "did not answer": pi swallows a handler exception
and returns no result (`core/extensions/runner.js`), so an exception is not a refusal
unless this file makes it one. An empty summary counts too, because pi turns only
`stopReason` "error" and "length" into exceptions -- a summarization that comes back
aborted would otherwise be persisted over the turns it failed to summarize.

Which local model goes first is not cosmetic. The set is every provider
`models.json` declares -- the guard's trust boundary is that declaration, not this
file's opinion about the endpoint -- but the *order* decides which route a tainted
summary traverses: largest declared `contextWindow` first, because the preparation was
sized for the model that was selected and the largest window needs the fewest
summarization calls (an input too big for a candidate's window is chunked across it,
below); then by how far the endpoint stays inside this host's own network (loopback,
then RFC1918, then `.local`, then anything else). A plain name sort cannot do that job
-- measured, `"llm01-halogen/x".localeCompare("llm01-halogen-public/x")` is `1`, so the
alphabetical rule picked the public WAN route ahead of the LAN route and ahead of
loopback `local-omlx`. Every declared local model is offered rather than one, so the
rule does not rest on a single endpoint being up.

A window smaller than the preparation is no longer fatal. Measured 2026-12-15: a
tainted session selected on a 1M-context remote model serialized to 318,313 tokens
against halogen's native 262,144, so the only local summarizer 400'd before reading a
message, the cancel rule refused correctly, and the session was stuck -- `/compact`
could never succeed while the context kept growing. So when the serialized input does
not fit a candidate's fit budget -- its window minus the output, prompt, and summary
reserves and a safety margin that scales with the window (a quarter of it, floored at
8k, because chars/4 underestimates code and CJK in proportion to their share of the
chunk) -- that candidate is called once per chunk: pi's own `compact()` per chunk
with a synthesized preparation, each chunk's summary fed back as the next chunk's
`previousSummary`, so the merge is pi's UPDATE prompt and pi's summary format rather
than an invention here. The fit estimate uses pi's own
`serializeConversation(convertToLlm(...))` -- the same serialization `compact()`
sends, tool-result truncation included -- because `preparation.tokensBefore` is the
raw context and can be 3x the serialized size. Intermediate chunks carry empty
`fileOps` so the merged summary gets exactly one file list, usage is summed the way
pi's own `combineUsage` sums (the `cost` object is required on a persisted usage),
and the timeout bound restarts per chunk. Three sizing rules keep the estimate from
becoming the 400 the chunking exists to avoid: a chunk summary bigger than the
summary reserve re-packs the remaining messages before the next call (the UPDATE
prompt embeds it whole); a candidate that declares no window is never chunked; and a
window too small to leave a positive budget after the reserves is not chunkable at
all -- one doomed call per message would multiply the timeout bound for nothing. A
chunk killed by the extension's own timeout is rejected even when it returned text,
so a silent partial never persists as a success. The same chunking applies when the
selected model is local but cannot hold the input: handing that back to Pi would be
handing back the same 400, so the selection is chunked first and the host's other
local models follow -- once chunking makes any local candidate viable, refusing to
try them would be a refusal with no rationale. Folding a split-turn prefix into the
chunk stream keeps its content but loses pi's "Turn Context (split turn)" marker.

A clean session gets the same local models at the *end* of the candidate list, and
that is what makes the remote list survivable. The candidates can all be dead at
once: opencode-go enforces a weekly cap, and an expired OpenRouter key is invisible
to `getApiKeyAndHeaders`, which resolves a stored key without validating it, so the
key's death surfaces only as a failed call. Measured 2026-12-06 with both true at
once -- 429 `GoUsageLimitError` from opencode-go, then 401 "User not found" from
OpenRouter -- and the compaction died, because returning `undefined` is not neutral:
Pi then summarizes with the selected model, which is the opencode-go model that had
just failed. Local models behind the remote ones remove that cliff, and the last
notify names every failure and the model Pi is about to try, instead of the last
"falling back" being the last thing seen before a dead compaction. Each attempt is
bounded by a wall-clock timeout, because pi sets none for compaction and the declared
LAN endpoints have no failover by design: an off-network laptop asking for
`192.168.0.29` hangs rather than erroring, and pi awaits this handler.

That cross-extension import is load-bearing and has a layout requirement. pi
canonicalizes (realpaths) an extension path before importing it, so the two files
have to be siblings *after* realpath. Installing each as its own store path -- what
`source = ./extensions/<name>` does -- puts each in a private directory and the
import fails, and pi reports a failed extension rather than failing the switch, so
the symptom is a silently missing taint gate. `piExtensionStoreDir` therefore
copies both files into one store directory and `piExtensionFiles` links from it.
The loader test asserts both halves: the shared layout loads clean, and split
directories fail.

Renaming an extension is not enough on its own. Home-manager does not remove a
`home.file` entry that stopped being declared and the startup pruner only *reports*
undeclared extensions, so `compaction-openrouter.ts` would have stayed on disk and
kept answering `session_before_compact` -- and pi keeps the last handler result,
so an ungated remote OpenRouter summary would have overridden the taint-aware one.
`piRetiredExtensionNames` names such files and the activation deletes them.

### 6.2 `modules/home-manager/pi/default.nix`

- `piZdrRemoteModels` — the four `opencode-go` ids the operator treats as ZDR:
  `kimi-k3`, `kimi-k3.1-pro`, `glm-5.3`, `qwen4-max`. Adding a fifth is a deliberate act
  by whoever reads the provider's terms.
- `settings.enabledModels` — derived local patterns + the ZDR list + `pi.extraEnabledModels`.
- `piExtensionNames += "sops-routing-guard.ts"` so the pruner does not delete it.
- `piExtensionStoreDir` — both extension files installed from one store path, so the
  summarizer's sibling import of the guard resolves after pi realpaths them (§6.1).
- `piRetiredExtensionNames` — extensions this repo declared and renamed; the activation
  deletes them instead of only reporting them (§6.1).
- `packages += "npm:pi-secret-guard@1.2.15"`.

The summarizer's `opencode-go` candidate list is a copy of `piZdrRemoteModels`, not a
 derivation of it -- a `.ts` cannot read a Nix `let` at runtime. `scripts/
 pi-secret-guard-tests.sh` fails when an `opencode-go` id appears in `SUMMARIZERS`
 without also being in `piZdrRemoteModels`, so a retention decision made in Nix cannot
 be quietly contradicted by a stale copy in the extension.

The first version also generated `extensions/sops-routing-guard/config.json` and carried
two per-host escape hatches (`pi.secretGuardLocalProviders`, and `pi.extraEnabledModels`
in the guard's path). Both were removed with decision 2: the escape hatch had no
consumer, and it fed the guard's local set without feeding `enabledModels`, which is a
way to diverge the two consumers that §5 says are one.

### 6.3 Companion pin: pi-secret-guard

`sops-routing-guard` guards the inbound direction: what a model is shown.
`pi-secret-guard@1.2.15` guards the outbound one: it intercepts `git commit` and
`git push`, regex-scans the diff, then asks the session's current model to review what
the regex missed. No extra key, no extra provider, and no scan runs unless a commit or
push is attempted.

Two consequences of that design are worth stating:

- The diff is reviewed by **whatever model is selected**. A secret-bearing diff can
  therefore be sent to a non-ZDR remote model, since G1 is a scope and not a boundary.
  Accepted: the guard's own value is highest when the session is on a local model, which
  is where commits happen.
- The pin imports its values from the old package name `@mariozechner/pi-coding-agent`,
  and an extension that fails to load exits the run rather than warning. It works
  because pi still maps that legacy name to its own entry — pi's docs state the mapping
  as a stable fact, which is the thing to rely on; a `loader.js` line number in a
  specific build is not. The pin lives in `default.nix`, where a version bump is
  reviewed.

## 7. Failure handling

| Situation | Behaviour |
|---|---|
| `models.json` missing, unparseable, or naming no providers | provider set is empty, so every provider is remote and every secret read is blocked; one error notify says the configuration could not be read |
| `ctx.model` undefined | treated as remote: blocked |
| provider not in the set | treated as remote: blocked |
| `model_select` with no `previousModel` | reverts to the model captured at taint time; if that is also unknown, the operator is told to switch back by hand |
| `pi.setModel()` returns `false` (no auth for that provider) | pi reports failure by return value, not by throwing. The return is checked; a failed revert produces a second error notify telling the operator not to send another message, because the secret is still in context and only a manual switch or `/new` stops it |
| revert triggers `model_select` again | the re-entrancy flag makes the nested call fall through — asserted by the harness, which counts the calls |
| print or JSON mode (`pi -p`) | `ctx.hasUI` is false, so `notify` and `setStatus` do nothing: the revert still happens and the block still happens, silently. Accepted — the headless operator is a script, and a refusal it can read is the block reason |
| a host opts out of pi (`pi.enable = false`) | nothing new is written. A `settings.json` merged earlier keeps its `enabledModels` until removed by hand |
| a Nix switch changes the provider set mid-session | the set is read at `session_start`, so a running pi keeps the previous set until the next session |

## 8. Alternatives considered

**Isolation instead of an in-process gate.** Two pi profiles — one holding the age key
and `~/.ssh` and only local providers, one with neither — enforce retention at the
filesystem rather than at a hook. pi's own security doc recommends container, VM or
profile isolation as the strongest practical option, and `--agent-dir` is already
relied on elsewhere in this module. Rejected for this change, not in principle: the
workflow that motivated it is editing `secrets.dec.yaml` and `.sops.yaml` in the same
session, and a second profile makes the handoff between "can see secrets" and "can think"
manual for every task rather than at the one moment a model switch happens. If the gate
proves annoying in practice this is the alternative to reach for, and it subsumes it.

**Never let the agent decrypt.** Render secrets through sops-nix templates the agent
cannot read, so decryption is a human step and taint is impossible. Rejected: this repo's
SOPS workflow is agent-driven on purpose (`sops -d`, edit, `sops -e`), and the
bootstrap paths in `AGENTS.md` depend on the agent being able to read the plaintext
scratch file.

**Narrowing only, no extension.** `piZdrRemoteModels` plus `enabledModels` is about ten
lines of Nix and delivers G1's scope. It delivers nothing of G2: an untainted session
that toggles the picker reaches every retaining endpoint, and a session that read a
secret has no reminder that switching ships it. The extension is what turns G2 from a
habit into a refusal.

## 9. What this does not stop

Each limit is marked **accepted** (will not be fixed), **mitigated** (something reduces
it), or **deferred** (§12).

1. **`grep` is gated on its search root, not on the whole tree.** pi's grep is a ripgrep
   wrapper that returns matching line text, so a recursive search can disclose a file it
   never names: `grep -r password .` returns lines from `secrets.dec.yaml` without ever
   mentioning it. The gate refuses a root matching the path table -- symlink-resolved, so
   a link cannot hide behind its own name -- or a directory whose **top level** holds a
   secret-named file, each entry tested by its full path so table entries naming a file
   inside a directory (`.aws/credentials`, `.pi/agent/auth.json`) catch a grep of the
   holding directory; a root that cannot be listed is refused, failing closed.
   Consequences, stated:
   - A plaintext secret below the top level of the searched tree still gets through --
     `grep -r password .` in a repo whose `secrets.dec.yaml` sits in `secrets/` is
     allowed. **Accepted**, because the alternative is a tree walk on every grep or
     refusing recursive search outright, and the second is the kind of blunt refusal that
     gets a guard switched off. Asserted as a test, so the hole is on the record rather
     than a surprise.
   - The sweep overmatches. pi passes `--hidden` but ripgrep still honours `.gitignore`,
     so a gitignored top-level `.env` can never appear in grep output yet blocks every
     grep rooted there under a remote provider -- as does a `glob`-narrowed search that
     excludes the triggering file. The refusal fires only on a remote or unknown
     provider, so a local-provider secrets-editing session is unaffected; the cost lands
     on any fresh remote-provider session while a scratch file sits at a searched root.
     **Accepted** -- the cheap direction, same rule as
     bullet 5. (This repo's SOPS workflow does put `secrets.dec.yaml` at the repo root,
     and it is not gitignored -- a repo-root grep really would read it, so catching that
     is the rule working, not overmatching.)
   - Symlink resolution covers grep's root only. The `read` gate matches path text and
     does not resolve symlinks -- the read *tool* follows a symlink named innocuously
     and the gate misses it; that gap predates this rule and is the
     same class as bullet 3's evasive caller. **Accepted.**
   - The sweep is the `grep` tool's. A recursive search run through `bash` --
     `bash grep -r password .` in the same dirty directory -- is not swept: the bash
     gate table-tests command tokens, and `.` names the cwd without listing it.
     **Accepted** -- the same text-matching class as bullet 3; sweeping bash would
     mean running shell semantics over command text.
   - Replay re-reads the filesystem for a recorded grep, so live and replay can
     disagree on directory sweeps: a recorded directory grep re-taints only while the
     secret-named file is still in that root (clean up `secrets.dec.yaml` before the
     fork and the replay comes back clean while the transcript still holds the matched
     lines); a recorded root that can no longer be resolved at all taints anyway,
     replay failing closed where the live gate lets grep fail on its own; and a
     recorded relative root re-resolves against the cwd at replay time, which after a
     resume is not necessarily the directory that was searched -- when that re-resolved
     root exists and is clean the replay comes back clean, so this residual fails
     open. **Accepted** -- the
     fail-closed branch covers the tree-gone case, the over-taint direction is the safe
     one, and the stable direct-path arm carries the tested lifecycle cases.
   `find` and `ls` are name-only and genuinely are not a content path.
2. **G1 is a scope, not a boundary.** The picker can be toggled to `all` and `Ctrl+S`
   appends to `enabledModels`. **Accepted** for the same reason as decision 4: enforcing
   it would lock the operator out on a stale list.
3. **The gate matches text, so an evasive caller is not stopped.** `python -c 'open(...)'`,
   `base64 -d`, `openssl enc -d`, `curl file://`, and any secret store not enumerated
   here slip through. **Accepted** — this is a heuristic over an unguarded default.
4. **Expansion is invisible.** `echo $TOKEN` and `$(...)` never show their value to a
   guard that reads command text. `printenv` and `export -p` are blocked because they are
   a common way to dump the environment, not because the class is covered. **Accepted.**
5. **Overmatch costs ordinary work, and on the taint side it is not a refusal.** `sops`
   plus any flag containing a `d` is treated as a decrypt; bare `env` matches `cd env`;
   `.env([.#]|$)` blocks `.env.example`. Under a remote provider each of those is a
   refusal the operator can see and route around, which is the cheap direction. Under a
   local provider the same match is not a refusal at all -- it taints the session, and
   the cost is deferred: the next `/model` switch is refused with "this session read
   secrets", and a tainted session on a remote model is summarized only by a local
   model -- if none answers, `session_before_compact` cancels rather than let the
   remote one do it. It announces the reason first, so this is visible, but it is the
   expensive half.

   Measured on a real session (2026-12-05): 5 tainting tool calls, 0 secrets disclosed.
   Two were a pattern phrase inside a quoted section label -- `echo "--- DATABASE_URL
   env ---"` -- and one was a scanner script whose own pattern table held
   `("vault read")`. The `cd env` this bullet originally cited is the rare spelling;
   the common one in agent work is a compound one-liner with a quoted label. So the
   command-phrase table runs against the command with quoted **data** blanked out
   (`stripQuotedData`), which clears that class. The scanner fails **closed**: a
   quoted argument is blanked only when something proves what it is. A quoted
   argument to a program introducer (`bash -c`, `python3 -c`, `nix-shell --run`) is
   code, not data, so its bare words survive and `bash -c 'printenv'` still taints;
   a quoted argument to a data introducer (`echo`, `printf`, `grep`/`rg`,
   `git commit -m`) is blanked; anything else quoted -- any other runner's quoted
   argument -- is kept as written and still taints. An earlier revision of this fix
   blanked unknown quoted text instead, which silently unblocked `ssh host
   'printenv'`, `bash -lc 'printenv'`, `sh -lc 'sops -d secrets.yaml'`, `docker exec
   web 'printenv'`, `nix develop -c 'printenv'` and every other runner outside a
   fixed list; the fail-closed default is what pins them. The **path** arm reads the
   raw command regardless, because `cat ".env"` is still `cat`ting `.env`.
   Residuals, all accepted:
   - A phrase in an unquoted data position still matches (`grep -rn printenv docs/`),
     and so does `cd env`. Over-taint -- the safe side.
   - The main new false-negative class versus scanning raw text is a secret phrase
     nested as a literal *inside* a recognized program body: clearing the scanner
     case means blanking the literals nested inside a program body, so a command
     written as one is blanked too --
     `python3 -c 'subprocess.run("sops -d f", shell=True)'` and
     `node -e 'execSync("printenv")'` no longer taint. Same class as bullet 3 -- an
     evasive caller was never stopped -- and the honest version of that is rare
     beside the quoted-label version, which was routine. (`awk 'BEGIN{system(...)}'`
     is *not* in this class: awk's bare quoted program is not a recognized
     introducer, so it is kept as written and taints.)
   - One known miss beside that class: `introducesData` splits the raw prefix on
     shell break characters without tracking which ones sat inside an earlier
     quoted literal, so a runner can borrow a data introducer through it --
     `ssh host "ps aux | grep" 'printenv'` blanks the second literal and does not
     taint. Contrived shape, the segment heuristic's one known miss; deferred.
   - The `coder external-auth access-token github` probe that this repo's `AGENTS.md`
     prescribes still taints, and deliberately: it is a credential fetch whose safety
     depends on the caller not printing the result. **Decided 2026-12-06 (issue #204
     F2): keep the taint and make it attributable.** The guard reads command text and
     cannot prove the `AGENTS.md` form captures the token into `$OUT` instead of
     printing it, so allowlisting the invocation shape would be unenforceable trust.
     The cost is bounded by F3: the taint names "credential fetch" as its trigger on
     every surface, and the operator clears it with `/secret-guard-clear` after
     confirming the probe ran safely. Recorded in
     `modules/home-manager/pi/AGENTS.md` so the agent warns before the deferred
     refusal, and pinned by a test so the probe is not silently allowlisted later.
6. **Taint is per process.** A delegated subagent runs its own pi with its own copy of
   the extension, so its own reads are gated by its own model — but a child reading under
   a local model can hand content back to a parent already on a remote model.
   **Accepted**, narrow.
7. **A secret already in a transcript from before this change** is not retroactively
   found. **Accepted.**
8. **Payload-level egress is not inspected.** pi's `before_provider_request` can replace
   the outbound payload and would be the place for a content-matching gate. **Deferred,
   with a reason**: providers that continue from a previous response may send only the
   part that is new, so the payload is not reliably the transcript. It would supplement
   the tool gate, not replace it.
9. **Operator override -- added, with a record (2026-12-06, issue #204 F3).** Every
   taint now names its trigger: `taintFromTranscript` returns a reason string instead
   of a boolean, the live gate stores the triggering call's reason, and the status
   line, the live notify, the `model_select` refusal and the resume/reload/fork warning
   all carry it (the status line carries a shortened form, so the footer stays
   readable). `/secret-guard-clear` clears a taint behind `ctx.ui.confirm` -- pi slash
   commands are typed by a human in the TUI, there is no tool a model can call to
   invoke one, and the confirm shows the operator the trigger and what clearing does
   and does not do. The clear is deliberately **not persisted**: resume, reload and
   fork re-derive the taint from the transcript, so clearing cannot launder a real
   leak across a restart, and it fails closed when `ctx.hasUI === false` -- no confirm
   can be shown in a non-interactive run. **Accepted residual:** the clear leaves no
   record beyond the session's own notify stream; a knowing override is possible, but
   no longer silent, and the previous reason is stated in the clearing notice.

## 10. Verification

All of it is reproducible from the repo.

```
scripts/pi-secret-guard-tests.sh          # 178 behavioural checks
nix flake check --no-build                # rc 0
nix build --no-link --impure --expr \
  'builtins.getFlake (toString ./.).homeConfigurations.<host>.activationPackage'
```

`scripts/pi-secret-guard-tests.sh` needs `bun` and a resolvable copy of pi (it looks in
the usual global-install locations; `PI_MODULE_DIR` overrides). It builds a temp agent
directory with a synthetic `models.json`, so no real provider, path or model is touched.
The wrapper also links the discovered module into `$REPO/node_modules/@earendil-works/`
for the run (node_modules/ is gitignored; the link is removed after): the summarizer
imports `compact` from the bare package name at runtime, and without the pin bun
resolves that specifier through its install cache -- measured 2026-12-06, where a stale
cache entry made every run die with an unrelated resolution error. The 178 checks cover:
the provider set coming from `models.json`; a missing or empty
`models.json` blocking everything and announcing itself; local allow plus taint; the
refusal and single revert on a tainted model switch; the revert fallback when
`previousModel` is absent; a `setModel` returning `false` being reported; twelve blocked
path and command cases under a remote provider; the grep rule, including a directory
holding `secrets.dec.yaml`, the sweep catching multi-component table entries
(`.aws/credentials`, `.pi/agent/auth.json`), symlinked roots resolved to their targets,
pi's `@` prefix, pi's lexical `..` collapsing and `file://` roots, a directory that
cannot be listed being refused fail-closed, a cwd whose name matches the table not
poisoning a clean root, an
omitted path falling back to the cwd, and the below-top-level hole asserted as allowed;
eight ordinary-work cases; the quoted-data rule from both sides -- a quoted pattern
phrase, a quoted section label and a scanner script holding `"vault read"` all pass,
while `bash -c 'printenv'`, `nix-shell --run 'printenv'` and a quoted `~/.ssh/id_ed25519`
still taint, and the fail-closed default is pinned on the runners the blank-by-default
revision let through (`ssh host 'printenv'`, `bash -lc 'printenv'`, `docker exec web
'printenv'`, `nix develop -c 'printenv'`, `awk 'BEGIN{system("printenv")}'`); and a
transcript whose only flagged calls quoted a phrase replays clean; the full session lifecycle including `reload`, `resume` and
`fork` re-derivation from recorded `read` and `grep` calls, replay failing closed on a
recorded grep whose root can no longer be resolved, a clean transcript not coming
back tainted, and prose that merely names a secret file not tainting; the compaction
summarizer driven through a stubbed `compact`, so the summarization call itself is
exercised and no test can reach a socket -- a tainted session summarizing with the
local model with no remote one probed, cancelling instead of falling through when the
local call throws, returns no summary, has no resolvable auth or is missing from the
catalogue, cancelling for the right reason when `models.json` declares no local
provider or cannot be read, a handler exception on a tainted session being a refusal
rather than a silent fall-through, a clean session ending on the local model and
naming every failure plus the model Pi will try, local candidates ordered
biggest-context first with the LAN route ahead of the public one, and the selected
model not being tried twice; and a negative
control proving pi's loader reports a broken extension, so the load check is sensitive
rather than vacuous. Added 2026-12-06 with the attribution and clear: taint attribution
on every surface (the status line, the live notify, the `model_select` refusal and the
resume warning each name the trigger; an unreadable transcript taints with a named
reason instead of an anonymous one); the operator clear (the command is registered, a
declined confirm keeps the taint, the confirm shows the operator the trigger, a
confirmed clear empties the status line and unblocks the remote switch, a cleared taint
re-derives on resume, and clearing a clean session is a no-op that skips the confirm);
the probe decision (the `AGENTS.md`-prescribed probe form runs under a local provider
and taints attributed to "credential fetch", and is blocked under a remote provider);
and the summarizer attributing its intervention or cancellation to the trigger.

Measured 2026-12-02 on the coder-workspace generation: `models.json` providers
`["llm01-halogen"]`; `settings.json` `enabledModels`
`["llm01-halogen/*", "opencode-go/kimi-k3", "opencode-go/kimi-k3.1-pro",
"opencode-go/glm-5.3", "opencode-go/qwen4-max"]`; `packages` ending in
`npm:pi-secret-guard@1.2.15`; `~/.pi/agent/extensions/` containing `sops-routing-guard.ts`
and no guard config directory.

Per-host provider sets. The two coder workspaces are read from the generated
`models.json` inside each built generation. The laptops are read from their own
`userOptions.nix` instead, because a darwin activation cannot be built on this Linux
machine and claiming a measured number for them would be a lie about the method:

| host | providers | how it was read |
|---|---|---|
| `coder-workspace` | `llm01-halogen` | generated `models.json` |
| `coder-workspace-titan` | `llm01-halogen` | generated `models.json` |
| `vps` | `llm01-halogen` | declares no pi overrides; not rebuilt in this pass |
| `macbookpro` | `llm01-halogen`, `llm01-halogen-public`, `local-omlx` | `home/hosts/macbookpro/userOptions.nix` |
| `macbookair` | `llm01-halogen`, `llm01-halogen-public` | `home/hosts/macbookair/userOptions.nix` |
| `oracle` | none — `pi.enable = false` | host config |

**Coverage that is easy to miss.** The guard installs wherever
`modules/home-manager/base.nix` is imported, which is not only the `homeConfigurations`
in `flake.nix`: `hosts/wsl/configuration.nix` imports it for its `javier` user, so the
WSL NixOS configuration gets the extension, the pin and a `models.json` of its own. It
was missing from the first version's host list.

## 11. Files touched

| File | Change |
|---|---|
| `modules/home-manager/pi/extensions/sops-routing-guard.ts` | the gate |
| `modules/home-manager/pi/extensions/compaction-summarizer.ts` | taint-aware compaction, local summarizers in order; attributes the intervention or the cancellation to the trigger (2026-12-06); inputs too big for a candidate's window are chunked through pi's own `compact()` (2026-12-15) |
| `modules/home-manager/pi/default.nix` | `piZdrRemoteModels`, `enabledModels`, extension declaration, `pi-secret-guard` pin |
| `scripts/pi-secret-guard-tests.mjs` | the behavioural suite |
| `scripts/pi-secret-guard-tests.sh` | its entry point (finds bun and pi; pins the bare package specifier for the run) |
| `docs/superpowers/specs/2026-12-02-pi-secret-provider-routing-design.md` | this document |

## 12. Review outcome and open follow-ups

The review's blockers against the first version, and what happened to each:

| Finding | Resolution |
|---|---|
| `grep` claimed not to return content | claim corrected, and `grep` is now gated on its search root (§9 bullet 1) |
| G1 enforced by nothing while the goal said otherwise | goal restated as a scope (§2, decision 4); enforcement left to the operator |
| taint cleared on `reload`/`resume`/`fork` | fixed — re-derived from the transcript (decision 7) |
| `pi.setModel()` returns `false`, does not throw | fixed — return checked, failure escalated (§7) |
| verification existed in no file | fixed — `scripts/pi-secret-guard-tests.*` |
| fail-open fallback provider list | fixed — empty set, everything remote (decision 2, §5) |
| no rule when `previousModel` is undefined | fixed — model captured at taint time (decision 6) |
| pi's `docs/security.md` misattributed | corrected (§1, §2a) |
| `provider` and `piModels` never defined | §3 added |

Two simplifications the review argued for, one taken and one held:

- **Read locality from `models.json`** — taken as decision 2. It deleted a generated
  artifact, two design decisions, the fail-open fallback and a pruner entry.
- **Derive taint from the session on every check instead of holding a flag** — held. The
  re-derivation at `session_start` already closes the resume, reload and fork holes;
  recomputing on every `model_select` would remove one variable at an unmeasured cost on
  long sessions. Worth revisiting if the flag causes another bug.

Open, in the order they should be taken:

1. **Decide G1.** Either feed `piZdrRemoteModels` into the same revert that enforces G2,
   or accept permanently that the ZDR list is a convenience and say so in the goal. The
   worst state is the current one, where the list looks like a policy.
2. ~~**Operator override with a record.**~~ **Done 2026-12-06 (issue #204 F3):**
   `/secret-guard-clear` behind a `ctx.ui.confirm`, the trigger named on every surface,
   the clear non-persisting so resume re-derives it (§9 bullet 9).
3. ~~**Settle the `external-auth` probe against `AGENTS.md`.**~~ **Decided 2026-12-06
   (issue #204 F2): keep the taint and say so.** Documented in
   `modules/home-manager/pi/AGENTS.md`; the invocation shape is not allowlisted, because
   the guard cannot verify what the command text captures (§9 bullet 5).
4. **`pi-secret-guard` alias watch.** A load smoke test in CI that asserts the handlers
   registered, not merely that loading raised — the harness here already shows a broken
   named import is *not* reported as a load error.
5. **ZDR provenance.** The four ids are an assertion. If opencode publishes a
   machine-readable retention flag, `piZdrRemoteModels` should be derived from it.
6. **Payload gate** — §9 bullet 8, deferred with its reason.
