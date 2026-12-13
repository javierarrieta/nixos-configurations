**Structure map (extracted):** H1 line 1 → H2 §1 (20), §2 (70), §2a (113), §3 (129), §4 (281), §5 (304), §5a (362), §6 (386), §7 (873), §8 (895), §9 (950), §10 (1123), §11 (1252), §12 (1268); H3 §6.1 (388), §6.2 (483), §6.3 (649), §6.4 (752), §6.5 (851). No H4. No skipped levels, no out-of-order sections, blank line before every heading, all 12 code fences balanced (306/343, 347/360, 390/416, 473/477, 504/559, 623/629, 658/696).

**Standard coverage:** all five mandatory areas are present and correctly placed — Problem (§1), Goals + Non-Goals (§2/§2a), Proposed Architecture (§5/§5a/§6), Alternatives Considered (§8, eight rejected options with technical rationale, no maintainer-only rejections), Risks & Mitigations (§9, every bullet marked Accepted/Mitigated/Deferred). **No missing required headers and no header-hierarchy violations.** All internal references resolve: decisions 1–18, assertions 1–24 + 12a, §1–§12, §12 items 1–6, P1–P7.

---

**1. Major — §12 Review outcome and open follow-ups, lines 1275–1277 (and the disposition table 1296–1327)**
The sentence "the rows that say 'Fixed' should be read as 'fixed in the round-3 revision' **where the disposition says so**" points at a marker that does not exist. Every disposition cell in the table reads `Fixed: …`, `Fixed in part: …` or `Contested in part: …`; none says anything about round 3. A fresh reader cannot determine which rows round 3 re-opened, which is exactly the ambiguity the sentence claims to resolve.
*Fix:* add a fourth column `Round` (or a `Reopened in round 3` marker) to the table and make the sentence point at it, or delete the sentence.

**2. Major — §12, lines 1268–1295 vs front matter line 4**
Line 4 promises "§12 records what each round changed", but §12 tabulates only round 1 (B1–B7, M1–M25). Round 2's blockers and round 3's five blockers / eleven majors are summarised in prose (1274–1289) and delegated to `round2/` and `round3/` directories that a reader of the spec alone cannot audit. Closure of round 3 is therefore unverifiable in-document.
*Fix:* add `Round-2 dispositions:` and `Round-3 dispositions:` tables with the identical three-column shape, or retitle §12 to say explicitly that only round 1 is tabulated and drop the line-4 claim.

**3. Major — Front matter, lines 3–6 vs body lines 1168 and 1282**
`**Updated:** 2026-12-11` and `**Status:** draft, reviewed twice` contradict the body: §10's P4 block is dated "Read 2026-12-12" (line 1168) and §12 describes a round-3 pass (line 1282). The header is the only place a reader dates the document, and it is one round and one day behind the content.
*Fix:* update `Updated` to the round-4 revision date and restate Status as "reviewed three times, round 4 pending".

**4. Major — §9 bullet 10, lines 1032–1036**
Broken sentence with a dangling fragment: "…the fallback re-dispatches that model, with withholding intact, rather than surfacing an error. **was already dispatched.** **Accepted**: …". The condition ("when the previous dispatch is itself among `chosen`") is stated mid-sentence and the orphan clause leaves the risk statement self-contradictory — a reader cannot tell whether the accepted risk is "keeps running" or "was already dispatched".
*Fix:* rewrite as one conditional: "**A tainted session whose previous dispatch is itself among `chosen` keeps running with withholding** rather than failing: the fallback re-dispatches the model that was already dispatched. **Accepted**: …".

**5. Major — §6.2 Per-turn budget, line 593**
Orphan fragment `covers the cap.` sits alone between the budget paragraph and the `**Actions.**` table. It is an edit remnant with no subject; it renders as a one-sentence paragraph immediately before a normative table.
*Fix:* delete it, or fold the intended clause into the preceding sentence.

**6. Major — §10 Verification, probe table 1131–1141 vs probe results 1143–1183**
Results are recorded for P1, P2, P4 and P6 only. P3 (1137), P5 (1139) and P7 (1141) have none, yet all three are load-bearing elsewhere: P5 is the stated check that `model_select` and router dispatch do not interact (line 849), P7 is the stated basis for accepting the egress risk in §9 bullet 7 (line 1009) and for B3's "Fixed in part" disposition (line 1301), and P3 is the premise of `dispatchedProvider` (§3, §6.4). §10 also frames probes as "run before the implementation is trusted" while the implementation is already on the branch (see finding 7).
*Fix:* add explicit `P3 / P5 / P7 — not yet run; blocks <claim>` rows to the results block so the gap is stated rather than silent.

**7. Major — §6.5 (851–871) and §11 (1252–1266): prospective tense against an already-changed tree, and no status column**
Both sections describe as pending work that the cited files already contain: `default.nix:752` already lists `"secret-routing.ts"` in `piExtensionNames`; `default.nix:117-124` already carries the `typesafe` filter that §6.1 lines 473–477 presents as new; `default.nix:354-386` already emits the `optionalAttrs` override; `scripts/pi-secret-guard-tests.sh:18, 31-33, 159` already exports and passes `SECRET_ROUTING`, which §11's row says "must be added"; and `sops-routing-guard.ts` already exports `dispatchedProvider` (:686), `sessionTaint` (:718) and `refreshStatus` (:844) with `sessionTaintedWithSecrets`, `taintReason` and `taintedFromModel` gone. §11 is titled "Files touched" but has no status column, so a fresh reader cannot separate landed from pending (i.e. phase 2) work.
*Fix:* add a `Status` column to §11 (`landed` / `pending phase 2`), re-tense §6.5 accordingly, and state in §5a which phase-1 steps are already in the tree.

**8. Major — Stale line citations into the repo: lines 396 and 442, line 854, line 840**
Three pointers do not resolve to the content they name in the files as they stand:
- `default.nix:331` (lines 396, 442) for the `pi.publicApiKey` `optionalAttrs` idiom — the idiom is at `default.nix:338`.
- `default.nix:995-1013` (line 854) for "reports an undeclared extension name on stderr and does not delete it" — that block is at `default.nix:1046-1055`; 995–1013 is the skills-pruner.
- `sops-routing-guard.ts:214-232` (line 840) for "the extension contract" that exports must be pure functions of arguments and the filesystem — that rule is at `sops-routing-guard.ts:268-269`; 214–232 is the ledger-entry type block.
Other citations check out (`default.nix:117`, `99-101`, `113-126`, `784-795`).
*Fix:* re-cite the three, or replace line numbers with symbol anchors (`pi.publicApiKey` block, the `_pi_extension_names` loop, the `providerIsLocal` doc comment) so they stop rotting.

**9. Nit — §10 assertion list, line 1218**
`12a.` is not a CommonMark ordered-list marker. It terminates the list, renders the item as a plain paragraph, and restarts a second list at 13. *Fix:* renumber to 25 (and update any referrer) or nest it as an indented sub-item under 12.

**10. Nit — §10 assertion 12a, lines 1218–1220**
The assertion's justification is "the case round 1's truncation rule got wrong" — review-round history inside normative verification text, which will be meaningless once the rounds are archived. *Fix:* cite decision 17 instead.

**11. Nit — §7 failure table, rows 881–882 and 885–886**
Two overlapping pairs: "`models.json` unreadable at load" vs "`models.json` unreadable" (the second is subsumed by the first), and "router candidate has no credentials" vs "no candidate resolves and no previous dispatch exists" (the second is the tail of the first). A failure table with two rows per condition leaves a reader guessing which governs. *Fix:* merge each pair into one row with two clauses.

**12. Nit — §6.1 (388) vs §6.5 (851) headings**
Two sections describe the same file with asymmetric titles — full path `modules/home-manager/pi/default.nix` in §6.1, bare `default.nix` in §6.5 — and §6.5's content (extension registration, store paths, load order) is only partly "the store". *Fix:* rename §6.5 to `modules/home-manager/pi/default.nix — activation and store hygiene`, or fold it into §6.1.

**13. Nit — §9 heading (line 950)**
"What this does not stop" names only the limits; the section in fact carries the mitigations the standard requires. *Fix:* "Risks, limits and mitigations (what this does not stop)".

**14. Nit — §3 References, lines 277–278**
`models.md` and `llama-cpp.md` are listed as reference grammar but are cited nowhere in the document; the cited set is `extensions.md`, `virtual-models.md`, `models-configuration.md`, `session-format.md`. *Fix:* drop the two unused entries or cite them.

**15. Nit — §10, lines 1128–1129**
"no assertion may touch the network; the suite already enforces." — the clause has no object. *Fix:* "the suite already enforces this" or name the mechanism.

**16. Nit — §6.2 line 588 vs §10 lines 1160–1161**
"Measured cost is 0.4-0.6 s each" against P6's measured 0.40–0.59 s. The 0.6 upper bound has no cited measurement, and this is the number the per-turn worst-case arithmetic rests on. *Fix:* state 0.40–0.59 s, or cite the source of the extra margin.

**17. Nit — §9 list, line 1109/1110**
A blank line precedes item 18 where items 1–17 are contiguous, splitting the list's visual rhythm. *Fix:* remove the blank line.

**18. Nit — code fence labels**
Fences at 306, 347, 623 and 658 carry no language tag while 390/473 (`nix`) and 504 (`ts`) do. *Fix:* tag the ASCII diagrams and the `route()` pseudocode as `text` for consistency.