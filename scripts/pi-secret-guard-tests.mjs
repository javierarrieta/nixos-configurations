// Behavioural tests for modules/home-manager/pi/extensions/sops-routing-guard.ts.
//
// Why this exists: the guard's dangerous failures are all silent. A taint that is
// cleared on resume still lets the operator work -- until one /model switch ships
// an SSH key to a remote provider. A config read that falls back to a remembered
// provider list looks like "the guard is on" while it is granting secret reads to
// providers that host no longer declares. None of that shows up at build time, and
// `nix flake check` does not load the .ts at all, so this file is the only thing
// that exercises it.
//
// Run it with scripts/pi-secret-guard-tests.sh (that wrapper finds bun and the pi
// module). It touches no real state: the agent directory is a temp dir holding a
// synthetic models.json, and every model, provider and path is synthetic too.
//
// Design doc: docs/superpowers/specs/2026-12-02-pi-secret-provider-routing-design.md

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync, symlinkSync, chmodSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PI_MODULE = process.env.PI_MODULE ?? "@earendil-works/pi-coding-agent";
const GUARD = process.env.GUARD_PATH;
if (!GUARD) throw new Error("GUARD_PATH must point at sops-routing-guard.ts");
const COMPACTION = process.env.COMPACTION_PATH;
if (!COMPACTION) throw new Error("COMPACTION_PATH must point at compaction-summarizer.ts");
const SECRET_ROUTING = process.env.SECRET_ROUTING_PATH;
if (!SECRET_ROUTING) throw new Error("SECRET_ROUTING_PATH must point at secret-routing.ts");

const { isToolCallEventType, discoverAndLoadExtensions, serializeConversation, convertToLlm } = await import(PI_MODULE);
// The summarizer's chunking sizes its chunks with pi's own serialization helpers.
// The stub package below forwards these from the real module, so the shadowed copy
// measures the fit exactly the way real pi does. Both are pure string transforms --
// forwarding them keeps the stub's "no test can make a network call" property.
globalThis.__piRealSerializeConversation = serializeConversation;
globalThis.__piRealConvertToLlm = convertToLlm;
// The guard's namespace, not only its factory: the detector writes taints the guard's own
// fold must see, so a test that asked the detector what it wrote would be asking the
// wrong module. `sessionTaint` is that shared fold.
const guardModule = await import(GUARD);
const guard = guardModule.default;
const { sessionTaint } = guardModule;
// Importing the module does not call its factory, so the detector reads
// models.json when a test invokes it -- which is how one file can be tested both
// opted-in and not.
const detector = (await import(SECRET_ROUTING)).default;
// The adjudication deadline the detector actually passes to `classify()`, parsed from its
// source rather than restated here: the suite asserting a literal 1500 meant retuning the
// constant failed CI for a value change alone (2026-12-15, 1500 -> 4000). The test still
// proves the call carries *the* deadline; it just stops dictating which number it is.
const TIMEOUT_MS = Number(readFileSync(SECRET_ROUTING, "utf8").match(/const TIMEOUT_MS = (\d+)/)?.[1]);
if (!Number.isFinite(TIMEOUT_MS) || TIMEOUT_MS <= 0) throw new Error("could not parse TIMEOUT_MS from the detector source");

/**
 * Load a copy of the summarizer whose `compact` is a stub.
 *
 * The extension imports `compact` from pi by name, so the only way to drive the
 * summarization call -- success, throw, empty summary -- from a test is to shadow the
 * package next to a copy of the extension. That makes the block's "no test can make a
 * network call" claim structural for the copy the tests drive -- with the real `compact`
 * linked in, one permissive auth stub would be enough to put a socket on the wire --
 * but only for this copy: the loader blocks further down link the REAL pi module.
 *
 * Both files are copied into one directory because the summarizer imports the guard by
 * relative path -- the same layout home-manager installs them in.
 */
async function loadSummarizer() {
	const dir = mkdtempSync(join(tmpdir(), "sum-stub-"));
	const pkg = join(dir, "node_modules/@earendil-works/pi-coding-agent");
	mkdirSync(pkg, { recursive: true });
	writeFileSync(
		join(pkg, "package.json"),
		JSON.stringify({ name: "@earendil-works/pi-coding-agent", version: "0.0.0", type: "module", main: "index.js" }),
	);
	writeFileSync(
		join(pkg, "index.js"),
		[
			"export const compact = (...args) => globalThis.__piCompactStub(...args);",
			"export const serializeConversation = (...args) => globalThis.__piRealSerializeConversation(...args);",
			"export const convertToLlm = (...args) => globalThis.__piRealConvertToLlm(...args);",
		].join("\n") + "\n",
	);
	copyFileSync(GUARD, join(dir, "sops-routing-guard.ts"));
	copyFileSync(COMPACTION, join(dir, "compaction-summarizer.ts"));
	return (await import(join(dir, "compaction-summarizer.ts"))).default;
}

let pass = 0;
let fail = 0;
const failures = [];

function check(name, ok, detail) {
	if (ok) {
		pass++;
		console.log(`  ok    ${name}`);
	} else {
		fail++;
		failures.push(name + (detail ? ` -- ${detail}` : ""));
		console.log(`  FAIL  ${name}${detail ? ` -- ${detail}` : ""}`);
	}
}

// The status line carries the taint trigger -- "secrets in context: SSH directory",
// plus "+ REMOTE model" when the current provider is remote. These predicates
// assert the tainted state without pinning the wording.
function statusTainted(h, remote = false) {
	const s = h.status();
	if (typeof s !== "string" || !s.startsWith("secrets in context")) return false;
	return remote ? s.endsWith("+ REMOTE model") : !s.includes("+ REMOTE model");
}

/**
 * A temp agent dir whose models.json declares `providers`. Passing `null` writes
 * no file at all, which is the missing-configuration case.
 */
function agentDirWith(providers) {
	const dir = mkdtempSync(join(tmpdir(), "guard-test-"));
	if (providers !== null) {
		writeFileSync(
			join(dir, "models.json"),
			JSON.stringify({ providers: Object.fromEntries(providers.map((p) => [p, {}])) }),
		);
	}
	return dir;
}

/**
 * A harness around one loaded copy of the extensions: drives the handlers the way
 * pi does and records what the extension asked for.
 *
 * `options.detector` loads secret-routing.ts onto the same `pi` stub. Left off, the
 * guard-only tests run against exactly the extension set they had before the detector
 * existed -- which is why the default is off rather than on.
 */
function harness(agentDir, initialModel, options = {}) {
	process.env.PI_CODING_AGENT_DIR = agentDir;
	const handlers = {};
	let model = initialModel;
	const notes = [];
	let status = undefined;
	// Transcript and revert state live in this closure, not on the `harness`
	// function object. Function-object state is shared by every harness in the
	// file, so one test's `unreadable = true` silently applied to every later one
	// -- and a guard test that passes because of test order is worse than no test.
	let transcript = [];
	let projected = undefined;
	let unreadable = false;
	let setModelFails = false;
	let confirmAnswer = true;
	const confirmCalls = [];
	const commands = {};
	// Branch and ledger state. `branchEntries` models `getBranch()` -- the current
	// branch, which is not always every entry: an abandoned /tree branch is in
	// `transcript` and absent here. `appended` records what the extension wrote with
	// `pi.appendEntry`, so a test can assert the ledger without parsing the session.
	let branchEntries;
	let leafId = null;
	const appended = [];
	const virtualModels = [];
	// Registry seams for the classifier and the chat catalogue. Both are inert until a
	// test supplies them: a detector test that forgets to must fail loudly, not reach
	// the network.
	let catalog = [];
	let toolNames = 1;
	let lastResultEvent;
	// The persist-failure seam: the real `appendCustomEntry` throws when the entry cannot
	// be written (and rolls its in-memory append back). `makeTranscriptUnreadable` models
	// the read side, which is a different failure.
	let failAppend;
	let classifierModel;
	// pi's `ctx.scopedModels`: `readonly ScopedModel[]`, where a `ScopedModel` is
	// `{ model, thinkingLevel? }` -- the model is nested, not flattened, and `thinkingLevel` is
	// present only when the `enabledModels` pattern pinned one (e.g. `anthropic/*:high`). It is
	// resolved at session start from `--models` and `enabledModels`, and **empty means nothing was
	// scoped, i.e. every available model is usable** -- not "nothing is allowed". A router that
	// reads empty as an empty allowlist would block every dispatch on an unscoped host, and that
	// is exactly the mistake a fake which only ever held a populated list would hide.
	let scopedModels = [];
	let classifyResult = () => ({ api: "typesafe-system-one", answers: {}, stopReason: "stop" });
	const classifierCalls = [];
	const findOfTypeCalls = [];
	// Stamp a transcript with what pi always records on an assistant message: the
	// provider and model that produced it. `dispatchedProvider` reads that, and a fixture
	// without it models a transcript pi cannot produce -- which made every fixture look
	// like a session with no assistant message yet.
	const stamp = (entries) =>
		entries.map((entry) => {
			const message = entry?.message;
			if (message?.role === "assistant" && (typeof message.provider !== "string" || typeof message.model !== "string")) {
				return { ...entry, message: { ...message, provider: model.provider, model: model.id } };
			}
			return entry;
		});
	const ctx = {
		cwd: "/home/operator/project",
		get model() {
			return model;
		},
		// pi hands the handler an abort signal for nested work; the detector passes it to
		// `classify()` so Esc cancels an in-flight adjudication.
		signal: new AbortController().signal,
		hasUI: true,
		// Frozen on read, because pi's is `readonly` and a router that sorted or pushed to it in
		// place would be mutating session state that pi owns. ESM is strict mode, so the attempt
		// throws here instead of silently corrupting the scope for the rest of the session.
		get scopedModels() {
			return Object.freeze(scopedModels.map((entry) => Object.freeze({ ...entry })));
		},
		sessionManager: {
			buildContextEntries: () => projected ?? transcript,
			getEntries: () => {
				if (unreadable) throw new Error("stub: transcript unreadable");
				return transcript;
			},
			getBranch: () => {
				if (unreadable) throw new Error("stub: branch unreadable");
				return branchEntries ?? transcript;
			},
			getLeafId: () => leafId,
		},
		modelRegistry: {
			getAll: () => catalog,
			// The arguments are recorded, not ignored: `findOfType` is what NAMES the
			// classifier, so a stub that accepted anything would let a shipped detector point
			// adjudication at a remote decision model and still pass the whole suite.
			findOfType: (type, provider, id) => {
				findOfTypeCalls.push([type, provider, id]);
				return classifierModel;
			},
			classify: async (m, context, options) => {
				classifierCalls.push({ model: m, context, options });
				return typeof classifyResult === "function" ? classifyResult(context, options) : classifyResult;
			},
		},
		ui: {
			notify: (message, level) => notes.push({ level, message }),
			setStatus: (_key, value) => {
				status = value;
			},
			confirm: async (title, message) => {
				confirmCalls.push({ title, message });
				return confirmAnswer;
			},
		},
	};
	const setModelCalls = [];
	const pi = {
		on: (name, fn) => {
			handlers[name] = fn;
		},
		// pi's contract: returns false when the provider has no auth, and the
		// nested model_select fires before this resolves.
		setModel: async (next) => {
			setModelCalls.push(next);
			if (setModelFails) return false;
			const previous = model;
			model = next;
			await handlers.model_select({ model: next, previousModel: previous, source: "set" }, ctx);
			return true;
		},
		// The guard registers its operator clear command here; the real
		// ExtensionAPI exposes the same method.
		registerCommand: (name, opts) => {
			commands[name] = opts;
		},
		// The ledger writer. The real `appendCustomEntry` parents the entry to the
		// current leaf, appends it to the branch and to the raw entry list, and makes
		// it the new leaf; a stub that only recorded it would make `sessionTaint`
		// look broken for a reason that does not exist in pi.
		appendEntry: (customType, data) => {
			if (failAppend && failAppend(customType)) throw new Error(`stub: ${customType} could not be persisted`);
			const entry = { type: "custom", customType, data, id: `e${transcript.length + 1}`, parentId: leafId };
			transcript.push(entry);
			if (branchEntries && branchEntries !== transcript) branchEntries.push(entry);
			appended.push(entry);
			leafId = entry.id;
		},
		registerEntryRenderer: () => {},
		registerVirtualModel: (definition) => {
			virtualModels.push(definition);
		},
	};
	guard(pi);
	if (options.detector) detector(pi);
	const api = {
		ctx,
		notes,
		status: () => status,
		model: () => model,
		setModelCalls,
		commands: () => commands,
		confirmCalls: () => confirmCalls,
		setConfirm: (v) => {
			confirmAnswer = v;
		},
		// Invoke a pi slash command the way the TUI does: the handler receives
		// (args, ctx).
		async runCommand(name, args = "") {
			const cmd = commands[name];
			if (!cmd) throw new Error(`harness: no command registered named ${name}`);
			return cmd.handler(args, ctx);
		},
		// Load a transcript into the stub session manager and fire session_start.
		// `withProjected` is what buildContextEntries returns, so a test can model
		// an earlier compaction: the raw transcript keeps the tool call, the
		// retained projection shows only the summary.
		start: (reason, entries, withProjected, opts = {}) => {
			transcript = stamp(entries ?? []);
			projected = withProjected;
			branchEntries = opts.branch ? stamp(opts.branch) : undefined;
			leafId = opts.leafId ?? null;
			return handlers.session_start({ reason }, ctx);
		},
		// What the extension wrote with `pi.appendEntry`, in order.
		appended: () => appended,
		virtualModels: () => virtualModels,
		classifierCalls: () => classifierCalls,
		// The `findOfType` arguments, so the classifier's identity can be asserted.
		findOfTypeCalls: () => findOfTypeCalls,
		// Model the classifier: the catalog entry `findOfType` answers, and the result
		// `classify` returns (a value, or a function of the request).
		setClassifier: (m, result) => {
			classifierModel = m;
			if (result !== undefined) classifyResult = result;
		},
		setCatalog: (models) => {
			catalog = models;
		},
		// Model the session scope. Accepts bare models (wrapped as pi wraps them) or explicit
		// `{ model, thinkingLevel }` items when a test cares about a pinned thinking level.
		// Pass `[]` to model a host with no scoping configured -- every model usable.
		setScopedModels: (entries) => {
			scopedModels = (entries ?? []).map((entry) =>
				entry && typeof entry === "object" && "model" in entry ? { ...entry } : { model: entry },
			);
		},
		// Model a branch that is not the whole transcript: pass the entries
		// `getBranch()` should return, and optionally the leaf id.
		setBranch: (entries, leaf) => {
			branchEntries = entries;
			leafId = leaf ?? null;
		},
		// The handler names the loaded extensions registered, so a test can assert that a
		// host which did not opt in registered nothing at all.
		registered: () => Object.keys(handlers),
		// The per-turn boundary. pi fires `input` for a message the operator typed, before
		// the turn's tool calls; the detector's per-turn budget counter resets here.
		input: async () => handlers.input?.({ type: "input", text: "next question" }, ctx),
		// The other run boundary: pi fires `agent_start` for every low-level agent run,
		// including the ones an extension command drives, which skip `input` entirely. The
		// detector resets its per-turn budget here too, so a test can fire it alone.
		agentStart: async () => handlers.agent_start?.({ type: "agent_start" }, ctx),
		// Fire `tool_result` the way pi does: after execution, with the result the tool
		// produced. The guard does not handle this event, so the only handler here is the
		// detector's -- and a harness call without the detector loaded is a test bug, not a
		// clean result.
		result: async (toolName, content, extra = {}) => {
			const handler = handlers.tool_result;
			if (!handler) throw new Error("harness: tool_result is not registered (load the detector)");
			lastResultEvent = { type: "tool_result", toolName, toolCallId: `t${toolNames++}`, input: {}, content, isError: false, ...extra };
			return handler(lastResultEvent, ctx);
		},
		// The event `result()` just fired, so a test can build the transcript message that
		// corresponds to it (the re-scan keys on `toolCallId`).
		lastResultEvent: () => lastResultEvent,
		// The request-time hook: pi hands it the list the request will carry and sends the
		// result as returned.
		contextWithSystem: async (messages) => handlers.context_with_system?.({ type: "context_with_system", messages }, ctx),
		// Make getEntries throw, the unreadable-transcript case.
		makeTranscriptUnreadable: () => {
			unreadable = true;
		},
		// Make `pi.appendEntry` throw for the entry types the predicate matches, the
		// persist-failure case.
		failAppend: (predicate) => {
			failAppend = predicate;
		},
		// Make pi.setModel return false (no auth for the revert target).
		failSetModel: (value) => {
			setModelFails = value;
		},
		call: async (toolName, input) => {
			// pi records the assistant message that issued the call *before* `tool_call`
			// fires -- it is what `dispatchedProvider` reads, and a harness that skipped it
			// would model a state pi cannot reach.
			const toolCallId = `t${transcript.length + 1}`;
			const assistant = {
				message: {
					role: "assistant",
					provider: model.provider,
					model: model.id,
					content: [{ type: "toolCall", id: toolCallId, name: toolName, arguments: input }],
				},
			};
			transcript.push(assistant);
			if (branchEntries && branchEntries !== transcript) branchEntries.push(assistant);
			const event = { toolName, toolCallId, input };
			if (!isToolCallEventType(toolName, event)) throw new Error(`harness: ${toolName} is not a tool_call event`);
			const result = await handlers.tool_call(event, ctx);
			return result?.block === true ? result : undefined;
		},
		select: (next, previous) => {
			// pi fires model_select after the switch has already happened, so the
			// harness moves the model first and lets the handler revert it.
			model = next;
			return handlers.model_select({ model: next, previousModel: previous, source: "cycle" }, ctx);
		},
	};
	return api;
}

const LOCAL = { provider: "local-selfhosted", id: "model-a" };
const REMOTE = { provider: "remote-hosted", id: "model-b" };

// A transcript as pi records it: assistant messages whose content carries toolCall
// blocks with `name` and `arguments`.
const transcriptWithSecret = [
	{ message: { role: "user", content: "read the key" } },
	{
		message: {
			role: "assistant",
			content: [{ type: "toolCall", id: "c1", name: "read", arguments: { path: "~/.ssh/id_ed25519" } }],
		},
	},
];
const transcriptClean = [
	{ message: { role: "user", content: "why is CI red" } },
	{
		message: {
			role: "assistant",
			content: [{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "git status" } }],
		},
	},
];
// The same shape for the tool gated later than the other two. The recorded grep hits
// the table on its direct path, so replay does not depend on live filesystem state.
const transcriptWithGrepSecret = [
	{ message: { role: "user", content: "grep the tree for the password" } },
	{
		message: {
			role: "assistant",
			content: [{ type: "toolCall", id: "c1", name: "grep", arguments: { pattern: "BEGIN", path: "~/.ssh/id_ed25519" } }],
		},
	},
];
// A recorded grep whose root can no longer be resolved: the search may have read
// something before the tree went away, so replay has to fail closed on it. The path
// is synthetic (never created), which is exactly the deleted-directory case.
const transcriptWithGrepGoneRoot = [
	{ message: { role: "user", content: "grep the old repo for the password" } },
	{
		message: {
			role: "assistant",
			content: [{ type: "toolCall", id: "c1", name: "grep", arguments: { pattern: "password", path: "/home/operator/gone-repo" } }],
		},
	},
];

console.log("\nconfiguration source");
{
	const dir = agentDirWith(["local-selfhosted"]);
	const h = harness(dir, LOCAL);
	await h.start("startup");
	check("provider set comes from models.json", (await h.call("read", { path: "~/.ssh/id_ed25519" })) === undefined);

	const h2 = harness(agentDirWith(null), LOCAL);
	await h2.start("startup");
	const blocked = await h2.call("read", { path: "~/.ssh/id_ed25519" });
	check("missing models.json treats every provider as remote", blocked !== undefined);
	check(
		"missing models.json is reported, not silent",
		h2.notes.some((n) => n.level === "error" && /could not read providers/.test(n.message)),
	);

	const h3 = harness(agentDirWith([]), LOCAL);
	await h3.start("startup");
	check("empty provider set blocks rather than trusting a fallback list", (await h3.call("read", { path: "~/.ssh/id_ed25519" })) !== undefined);
	rmSync(dir, { recursive: true, force: true });
}

console.log("\nlocal provider: allow and taint");
{
	const h = harness(agentDirWith(["local-selfhosted"]), LOCAL);
	await h.start("startup");
	check("read of an SSH key is allowed", (await h.call("read", { path: "~/.ssh/id_ed25519" })) === undefined);
	check("session is now tainted", statusTainted(h));
	check("taint is announced once", h.notes.filter((n) => /now holds secret material/.test(n.message)).length === 1);
	check("sops decrypt allowed under a local provider", (await h.call("bash", { command: "sops -d secrets.yaml" })) === undefined);
}

console.log("\ntainted session switching to remote");
{
	const h = harness(agentDirWith(["local-selfhosted"]), LOCAL);
	await h.start("startup");
	await h.call("read", { path: "~/.ssh/id_ed25519" });
	await h.select(REMOTE, LOCAL);
	check("switch reverted back to the local model", h.model().provider === "local-selfhosted");
	check("revert fired exactly once", h.setModelCalls.length === 1, `calls=${h.setModelCalls.length}`);
	check("refusal explained to the operator", h.notes.some((n) => n.level === "error" && /Refusing to hand that/.test(n.message)));
}

console.log("\nrevert target when model_select has no previous model");
{
	const h = harness(agentDirWith(["local-selfhosted"]), LOCAL);
	await h.start("startup");
	await h.call("read", { path: "~/.ssh/id_ed25519" });
	// pi documents previousModel as undefined on the first selection; a resumed or
	// forked session has none either. The guard must fall back to the model that was
	// running when the taint happened.
	await h.select(REMOTE, undefined);
	check("falls back to the model captured at taint time", h.model().provider === "local-selfhosted");
	check("fallback revert fired once", h.setModelCalls.length === 1);
}

console.log("\nrevert that does not happen");
{
	const h = harness(agentDirWith(["local-selfhosted"]), LOCAL);
	h.failSetModel(true);
	await h.start("startup");
	await h.call("read", { path: "~/.ssh/id_ed25519" });
	await h.select(REMOTE);
	check(
		"a false return from setModel is reported (pi does not throw)",
		h.notes.some((n) => n.level === "error" && /did not happen/.test(n.message)),
	);
	check("and the session really is still on the remote model", h.model().provider === "remote-hosted");
}

console.log("\nremote provider blocks");
{
	const h = harness(agentDirWith(["local-selfhosted"]), REMOTE);
	await h.start("startup");
	const cases = [
		["read", { path: "~/.ssh/id_ed25519" }],
		["read", { path: "~/.config/sops/age/keys.txt" }],
		["read", { path: "~/.pi/agent/auth.json" }],
		["read", { path: "secrets.dec.yaml" }],
		["read", { path: "/run/secrets/host/network_env" }],
		["bash", { command: "sops -d secrets.yaml" }],
		["bash", { command: "cat ~/.ssh/id_ed25519" }],
		["bash", { command: "printenv" }],
		["bash", { command: "gh auth token" }],
		["bash", { command: "cat $HOME/.ssh/id_ed25519" }],
		["bash", { command: "cat --env-file=.env" }],
		["bash", { command: "sops -e secrets.dec.yaml > out" }],
	];
	for (const [tool, input] of cases) {
		check(`blocks ${tool} ${JSON.stringify(input)}`, (await h.call(tool, input)) !== undefined);
	}
	check(
		"block reason names a provider that is local here",
		(await h.call("read", { path: "~/.ssh/id_ed25519" })).reason.includes("local-selfhosted"),
	);
}

console.log("\ngrep is gated on what the search can sweep up");
{
	const root = mkdtempSync(join(tmpdir(), "secret-guard-grep-"));
	const clean = join(root, "src");
	const dirty = join(root, "repo");
	const deep = join(root, "deep");
	mkdirSync(clean, { recursive: true });
	mkdirSync(dirty, { recursive: true });
	mkdirSync(join(deep, "nested"), { recursive: true });
	writeFileSync(join(clean, "main.ts"), "export const x = 1;\n");
	writeFileSync(join(dirty, "secrets.dec.yaml"), "plaintext: yes\n");
	writeFileSync(join(deep, "nested", "keys.txt"), "AGE-SECRET-KEY-...\n");

	const h = harness(agentDirWith(["local-selfhosted"]), REMOTE);
	await h.start("startup");
	check(
		"grep of an SSH key is refused",
		(await h.call("grep", { pattern: "BEGIN", path: "~/.ssh/id_ed25519" })) !== undefined,
	);
	check(
		"grep of the SSH directory is refused",
		(await h.call("grep", { pattern: "x", path: "~/.ssh" })) !== undefined,
	);
	check(
		"grep of a clean single file is allowed",
		(await h.call("grep", { pattern: "x", path: join(clean, "main.ts") })) === undefined,
	);
	check(
		"grep of a clean directory is allowed",
		(await h.call("grep", { pattern: "x", path: clean })) === undefined,
	);
	check(
		"grep of a directory holding secrets.dec.yaml is refused",
		(await h.call("grep", { pattern: "password", path: dirty })) !== undefined,
	);
	// An omitted path means "search the cwd", so the cwd is what gets checked.
	h.ctx.cwd = dirty;
	check(
		"grep with no path is refused when the cwd holds secrets",
		(await h.call("grep", { pattern: "password" })) !== undefined,
	);
	h.ctx.cwd = clean;
	check(
		"grep with no path is allowed when the cwd is clean",
		(await h.call("grep", { pattern: "x" })) === undefined,
	);
	// Asserted so the hole stays documented instead of becoming a surprise: the sweep
	// check is one readdir of the search root, not a tree walk.
	check(
		"a secret below the top level of the searched tree still gets through",
		(await h.call("grep", { pattern: "AGE", path: deep })) === undefined,
	);
	check(
		"a nonexistent root is left for grep to fail on",
		(await h.call("grep", { pattern: "x", path: join(root, "nope") })) === undefined,
	);
	// The sweep must test each entry's full path under the searched root, not the bare
	// name: `.aws/credentials` and `.pi/agent/auth.json` name a file inside a directory
	// and can only match when the parent component is part of the tested string.
	const homeish = join(root, "homeish");
	mkdirSync(join(homeish, ".aws"), { recursive: true });
	writeFileSync(join(homeish, ".aws", "credentials"), "[default]\n");
	mkdirSync(join(homeish, ".pi", "agent"), { recursive: true });
	writeFileSync(join(homeish, ".pi", "agent", "auth.json"), "{}\n");
	check(
		"grep of a .aws directory holding credentials is refused",
		(await h.call("grep", { pattern: "x", path: join(homeish, ".aws") })) !== undefined,
	);
	check(
		"grep of a .pi/agent directory holding auth.json is refused",
		(await h.call("grep", { pattern: "x", path: join(homeish, ".pi", "agent") })) !== undefined,
	);
	// The sweep tests entries under the search root, not under the cwd: a cwd whose own
	// name matches the table (age-key matches anywhere in a string) must not poison
	// every clean search root.
	const cwdLookalike = join(root, "age-keys");
	mkdirSync(cwdLookalike, { recursive: true });
	h.ctx.cwd = cwdLookalike;
	check(
		"a cwd whose name matches the table does not poison a clean search root",
		(await h.call("grep", { pattern: "x", path: clean })) === undefined,
	);
	h.ctx.cwd = "/home/operator/project";
	// pi hands the search root to ripgrep unchanged, so a symlink is matched by what it
	// points at, not by its own name.
	mkdirSync(join(root, "elsewhere"), { recursive: true });
	writeFileSync(join(root, "elsewhere", "id_ed25519"), "key material\n");
	symlinkSync(join(root, "elsewhere", "id_ed25519"), join(root, "notes.txt"));
	check(
		"a symlink file pointing at an SSH key is refused",
		(await h.call("grep", { pattern: "BEGIN", path: join(root, "notes.txt") })) !== undefined,
	);
	symlinkSync(join(root, "elsewhere"), join(root, "backup-dir"));
	check(
		"a symlink directory whose target's top level holds a key is refused",
		(await h.call("grep", { pattern: "x", path: join(root, "backup-dir") })) !== undefined,
	);
	// pi strips a leading `@` before resolving a tool path; the guard has to strip it
	// too or `@<dir>` is checked as `<cwd>/@<dir>` while ripgrep searches <dir>.
	check(
		"a grep path with pi's @ prefix is checked against the same root",
		(await h.call("grep", { pattern: "password", path: "@" + dirty })) !== undefined,
	);
	// pi lexically path.resolves the root before searching, so a root that exists only
	// after `..` collapsing must be checked as the collapsed directory: as written it
	// does not exist, and a guard that skips the collapse allows it while ripgrep
	// searches the real one.
	check(
		"a grep path that exists only after lexical .. collapsing is refused",
		(await h.call("grep", { pattern: "password", path: join(dirty, "nope", "..") })) !== undefined,
	);
	mkdirSync(join(dirty, ".aws"), { recursive: true });
	writeFileSync(join(dirty, ".aws", "credentials"), "[default]\n");
	check(
		"a grep path naming a secret file through a dead .. hop is refused",
		(await h.call("grep", { pattern: "x", path: join(dirty, ".aws", "nope", "..", "credentials") })) !== undefined,
	);
	// pi converts a file:// URL to a path before resolving; unconverted, the URL is
	// checked as a relative string while ripgrep searches the converted directory.
	check(
		"a grep path given as a file:// URL is checked against the same root",
		(await h.call("grep", { pattern: "password", path: "file://" + dirty })) !== undefined,
	);
	// The fail-closed rule: a directory whose contents cannot be listed is refused
	// rather than waved through, because the sweep cannot prove it clean.
	const unlistable = join(root, "locked");
	mkdirSync(unlistable, { recursive: true });
	writeFileSync(join(unlistable, "main.ts"), "x\n");
	chmodSync(unlistable, 0o111);
	try {
		if (typeof process.getuid === "function" && process.getuid() === 0) {
			// root bypasses the directory mode, so the case would prove nothing here.
			check("unlistable-root refusal skipped when running as root", true);
		} else {
			check(
				"a directory that cannot be listed is refused, failing closed",
				(await h.call("grep", { pattern: "x", path: unlistable })) !== undefined,
			);
		}
	} finally {
		chmodSync(unlistable, 0o755);
	}

	// Under a local provider the same search taints rather than being refused.
	const l = harness(agentDirWith(["local-selfhosted"]), LOCAL);
	await l.start("startup");
	check(
		"grep of a secret path is allowed under a local provider",
		(await l.call("grep", { pattern: "BEGIN", path: "~/.ssh/id_ed25519" })) === undefined,
	);
	check("and it taints the session", statusTainted(l));
	rmSync(root, { recursive: true, force: true });
}

console.log("\nordinary work still runs");
{
	const h = harness(agentDirWith(["local-selfhosted"]), REMOTE);
	await h.start("startup");
	// The grep case points at a directory that really exists and really is clean: a
	// relative "src" would pass through the nonexistent-root path instead, which is not
	// the allow path this case is here to exercise.
	const dir = mkdtempSync(join(tmpdir(), "guard-ordinary-"));
	mkdirSync(join(dir, "src"), { recursive: true });
	writeFileSync(join(dir, "src", "main.ts"), "export const x = 1;\n");
	const cases = [
		["bash", { command: "git status" }],
		["bash", { command: "nix flake check" }],
		["bash", { command: "cat --env-file=flags.txt" }],
		["bash", { command: "sops updatekeys secrets.yaml -y" }],
		["bash", { command: "sops -e notes.yaml > out.enc" }],
		["read", { path: "modules/home-manager/pi/default.nix" }],
		["read", { path: "src/key-handler.ts" }],
		["grep", { pattern: "TODO", path: join(dir, "src") }],
	];
	for (const [tool, input] of cases) {
		check(`allows ${tool} ${JSON.stringify(input)}`, (await h.call(tool, input)) === undefined);
	}
	rmSync(dir, { recursive: true, force: true });
}

console.log("\nquoted literals are data, not commands");
{
	// The command-phrase table runs against a version of the command with quoted
	// *data* blanked out, because a phrase inside quotes is being named, not run.
	// Measured on a real session (issue #204): 5 tainting calls, 0 secrets, and two
	// of them were a quoted section label.
	const h = harness(agentDirWith(["local-selfhosted"]), REMOTE);
	await h.start("startup");
	const allowed = [
		'echo "--- DATABASE_URL env ---"',
		'echo "=== proxy-ish env ==="; ls',
		'grep -rn "gh auth token" docs/',
		"grep -rn 'vault read' docs/",
		'printf "%s\\n" "printenv is dangerous"',
		'echo "sops -d is the decrypt form"',
		// A scanner script whose own pattern table holds the literal phrases. The
		// interpreter runs this body, but the phrases are string data inside it.
		`python3 -c 'TABLE = [("vault read"), ("gh auth token")]'`,
		// Expansion has never been visible to this guard (design doc §9.4); asserted
		// here so the limit is on the record rather than a surprise.
		'echo "$env"',
		// Data introducers beyond echo/printf: a commit message and a bare printf.
		'git commit -m "feat: add env parsing"',
		"printf 'printenv\\n'",
		// Pin the accepted false-negative class (design doc §9 bullet 5): a phrase
		// nested as a literal inside a recognized program body is blanked. Without
		// these checks a later edit could silently flip the documented residual.
		`python3 -c 'subprocess.run("sops -d f", shell=True)'`,
		`node -e 'execSync("printenv")'`,
	];
	for (const command of allowed) {
		check(`allows ${JSON.stringify(command)}`, (await h.call("bash", { command })) === undefined);
	}
}
{
	// The other side of the same mechanism: everything that really reads a secret
	// still taints, including inside an interpreter's code argument, where the
	// quoted text is a program rather than data. `nix-shell --run` is this repo's
	// own documented invocation shape, so a quoted arg there is a command.
	const h = harness(agentDirWith(["local-selfhosted"]), REMOTE);
	await h.start("startup");
	const blocked = [
		"env | grep FOO",
		"printenv",
		"gh auth token",
		"sops -d secrets.yaml",
		"bash -c 'printenv'",
		'bash -c "printenv"',
		"sh -c 'sops -d secrets.yaml'",
		"nix-shell -p jq --run 'printenv'",
		// Quoted *paths* are the primary gate, so the path arm keeps the raw text.
		'cat "~/.ssh/id_ed25519"',
		"cat '.ssh/id_ed25519'",
		'cat ".env"',
		'grep -rn "x" ".ssh/"',
		// A path inside an interpreter's code body: the phrase arm blanks the nested
		// literal, the path arm still sees it in the raw command.
		`python3 -c 'open("/home/operator/.ssh/id_ed25519").read()'`,
		// Fail-closed default: a runner outside the program-introducer list keeps its
		// quoted argument as written, so all of these still taint. A blank-by-default
		// revision of stripQuotedData let every one of these through (review of #205).
		"ssh host 'printenv'",
		"bash -lc 'printenv'",
		"sh -lc 'sops -d secrets.yaml'",
		"docker exec web 'printenv'",
		"kubectl exec pod -- 'printenv'",
		"nix develop -c 'printenv'",
		"watch 'printenv'",
		"find . -exec 'printenv' ';'",
		// The $-double-quote branch in the taint direction: the literal is kept
		// because it can expand. `sops -d "$SECRETS"` matches outside the literal, so
		// it passes with or without the branch; `echo "printenv $FOO"` is the
		// discriminating case -- delete the branch and the literal blanks via the
		// echo-data rule and this clears.
		'sops -d "$SECRETS"',
		'echo "printenv $FOO"',
		// awk's bare quoted program is not a recognized introducer at top level, so
		// it is kept as written -- this pins the re-taint.
		`awk 'BEGIN{system("printenv")}'`,
		// The segment split in introducesData must not let a later runner borrow an
		// earlier data introducer: the ssh segment decides on its own, so the quoted
		// printenv is kept as written.
		"echo x; ssh host 'printenv'",
	];
	for (const command of blocked) {
		check(`blocks ${JSON.stringify(command)}`, (await h.call("bash", { command })) !== undefined);
	}
}

console.log("\nsession lifecycle");
{
	const h = harness(agentDirWith(["local-selfhosted"]), LOCAL);
	await h.start("startup");
	await h.call("read", { path: "~/.ssh/id_ed25519" });
	check("tainted after a secret read", statusTainted(h));
	await h.start("new");
	check("a new session starts clean", h.status() === undefined);
	check("and a remote switch is allowed from it", ((await h.select(REMOTE), h.model().provider) === "remote-hosted"));
}
{
	// The leak the lifecycle is about: reload/resume/fork carry the previous
	// conversation into fresh module state.
	for (const reason of ["reload", "resume", "fork"]) {
		const h = harness(agentDirWith(["local-selfhosted"]), LOCAL);
		await h.start("startup");
		await h.call("read", { path: "~/.ssh/id_ed25519" });
		await h.start(reason, transcriptWithSecret);
		check(`${reason} re-derives taint from the transcript`, statusTainted(h));
		await h.select(REMOTE, LOCAL);
		check(`${reason} then refuses the remote switch`, h.model().provider === "local-selfhosted");
	}
	// The same leak through the tool gated later than the other two: a recorded grep
	// must re-taint too, or /fork hands the transcript's grep output to a remote
	// model unchecked.
	for (const reason of ["reload", "resume", "fork"]) {
		const h = harness(agentDirWith(["local-selfhosted"]), LOCAL);
		await h.start("startup");
		await h.call("grep", { pattern: "BEGIN", path: "~/.ssh/id_ed25519" });
		await h.start(reason, transcriptWithGrepSecret);
		check(`${reason} re-derives taint from a recorded grep`, statusTainted(h));
		await h.select(REMOTE, LOCAL);
		check(`${reason} then refuses the remote switch after a grep`, h.model().provider === "local-selfhosted");
	}
	// Replay fails closed: a recorded grep whose root can no longer be resolved may
	// have read anything before the tree went away, so it taints even though a live
	// grep of the same missing root would be allowed through for grep to fail on.
	for (const reason of ["reload", "resume", "fork"]) {
		const h = harness(agentDirWith(["local-selfhosted"]), LOCAL);
		await h.start("startup");
		await h.start(reason, transcriptWithGrepGoneRoot);
		check(`${reason} taints on a recorded grep whose root is gone`, statusTainted(h));
		await h.select(REMOTE, LOCAL);
		check(`${reason} refuses the remote switch after a gone-root grep`, h.model().provider === "local-selfhosted");
	}
	const h = harness(agentDirWith(["local-selfhosted"]), LOCAL);
	await h.start("resume", transcriptClean);
	check("a clean transcript does not come back tainted", h.status() === undefined);
	const prose = [{ message: { role: "user", content: "we should rename secrets.dec.yaml to something else" } }];
	const h2 = harness(agentDirWith(["local-selfhosted"]), LOCAL);
	await h2.start("resume", prose);
	check("prose that merely names a secret file does not taint", h2.status() === undefined);
}
{
	// Resume straight onto a remote model: nothing has been sent yet, but the next
	// message would ship the secret, so the operator has to be told.
	const h = harness(agentDirWith(["local-selfhosted"]), REMOTE);
	await h.start("resume", transcriptWithSecret);
	check(
		"resuming tainted onto a remote model warns",
		h.notes.some((n) => n.level === "error" && /still holds them/.test(n.message)),
	);
	check("and the status line says so", statusTainted(h, true));
}
{
	// The warning and the footer answer "where does the NEXT request go", which is the
	// selected model -- not the model that last answered. Restoring does not fire
	// model_select (pi docs, Model Events) and the restored model is the last
	// `model_change` or assistant message, whichever is later, so this branch shape
	// resumes onto remote while its last assistant message is still local. Keying either
	// surface on `dispatchedProvider` skips the only warning this state has, and the live
	// fold is clean here, so nothing else would stop the next message.
	const switchedThenResumed = [
		{ message: { role: "user", content: "read the key" } },
		{
			message: {
				role: "assistant",
				// Explicit on purpose: `stamp()` would rewrite it to the harness model, and
				// then the two implementations would agree and this check would prove nothing.
				provider: "local-selfhosted",
				model: "model-a",
				content: [{ type: "toolCall", id: "c1", name: "read", arguments: { path: "~/.ssh/id_ed25519" } }],
			},
		},
		{ type: "model_change", provider: "remote-hosted", modelId: "model-b" },
	];
	const h = harness(agentDirWith(["local-selfhosted"]), REMOTE);
	await h.start("resume", switchedThenResumed);
	check(
		"a session that switched to remote before the resume warns",
		h.notes.some((n) => n.level === "error" && /still holds them/.test(n.message)),
		JSON.stringify(h.notes.map((n) => n.message)),
	);
	check("and the footer names the remote model", statusTainted(h, true), `status=${h.status()}`);
}
{
	// A persist failure on the heal must not also cost the warning. The unguarded version
	// threw out of `session_start`, so pi logged an extension error and the handler never
	// reached the warning or the footer -- the session was silently both un-healed and
	// un-announced. Asserted on what the operator is told, because that is what the
	// try/catch buys: the entry itself cannot exist, since the real append rolls its
	// in-memory write back and rethrows.
	const h = harness(agentDirWith(["local-selfhosted"]), REMOTE);
	h.failAppend((customType) => customType === "secret-routing.taint");
	let threw = false;
	try {
		await h.start("resume", transcriptWithSecret);
	} catch {
		threw = true;
	}
	check("a heal that cannot be persisted does not throw out of session_start", !threw);
	check(
		"and it says the taint could not be recorded",
		h.notes.some((n) => n.level === "error" && /could not be recorded/.test(n.message)),
		JSON.stringify(h.notes.map((n) => n.message)),
	);
	check(
		"and the remote warning still fires",
		h.notes.some((n) => n.level === "error" && /still holds them/.test(n.message)),
		JSON.stringify(h.notes.map((n) => n.message)),
	);
	check("and the failed heal wrote nothing", h.appended().length === 0, JSON.stringify(h.appended()));
}

// A recorded session whose only flagged calls are pattern phrases inside quoted
// literals. The guard sees text being *named*, not a command being run, so replay
// must come back clean: this is the shape that pinned a real session to local
// models while it disclosed nothing.
const transcriptWithQuotedPhraseOnly = [
	{ message: { role: "user", content: "what does the env look like" } },
	{
		message: {
			role: "assistant",
			content: [
				{
					type: "toolCall",
					id: "c1",
					name: "bash",
					arguments: { command: 'echo "--- DATABASE_URL env ---"' },
				},
				{
					type: "toolCall",
					id: "c2",
					name: "bash",
					arguments: { command: `python3 -c 'TABLE = [("vault read"), ("gh auth token")]'` },
				},
			],
		},
	},
];

console.log("\nreplay walks the raw transcript, so compaction cannot blind it");
{
	// A secret read that an earlier compaction summarized away: the retained
	// projection shows only the summary, the raw transcript still holds the
	// tool call. The summary may carry the secret onward, so a replay that
	// walked the projection would come back clean and let the next /model
	// switch ship that summary to a remote provider.
	const h = harness(agentDirWith(["local-selfhosted"]), REMOTE);
	await h.start("resume", transcriptWithSecret, [
		{ message: { role: "user", content: "[compaction summary] read the key per operator request" } },
	]);
	check(
		"a compacted-away secret read still taints the resume",
		statusTainted(h, true),
	);
}
{
	// Fail closed: an unreadable transcript is exactly the state in which a
	// secret could be hiding, so "cannot derive" taints rather than clears. The footer
	// still reports the SELECTED model -- the transcript being unreadable says nothing
	// about where the next request goes, and that is the question the footer answers.
	const h = harness(agentDirWith(["local-selfhosted"]), REMOTE);
	h.makeTranscriptUnreadable();
	await h.start("resume");
	check(
		"an unreadable transcript fails closed",
		statusTainted(h, true),
		`status=${h.status()}`,
	);
	// "Model unknown" is for the state where the selected model itself cannot be read:
	// that is the one case where the footer has no provider to name. The transcript here is
	// readable and its last assistant message names a local provider, so the missing
	// selection is the only cause left -- calling `makeTranscriptUnreadable` too would let
	// either cause produce the wording, and then the check would pass on the pre-fix footer
	// that keyed this on the transcript.
	const unknownTranscript = transcriptWithSecret.map((entry, i) =>
		i === 1 ? { ...entry, message: { ...entry.message, provider: "local-selfhosted", model: "model-a" } } : entry,
	);
	const unknown = harness(agentDirWith(["local-selfhosted"]), undefined);
	await unknown.start("resume", unknownTranscript);
	check(
		"an unknown selected model says so rather than guessing",
		statusTainted(unknown) && /model unknown/.test(unknown.status() ?? ""),
		`status=${unknown.status()}`,
	);
}
{
	// The over-taint direction, on the replay path: a session whose only flagged
	// calls quoted a pattern phrase must not come back tainted, or the false
	// accusation survives every resume and only /new clears it.
	const h = harness(agentDirWith(["local-selfhosted"]), REMOTE);
	await h.start("resume", transcriptWithQuotedPhraseOnly);
	check("a quoted-literal-only transcript replays clean", h.status() === undefined, `status=${h.status()}`);
}

console.log("\ntaint attribution (issue #204 F3)");
{
	// A taint that cannot name its trigger is a false accusation the operator
	// cannot evaluate. Every surface -- status, notify, refusal -- must carry it.
	const h = harness(agentDirWith(["local-selfhosted"]), LOCAL);
	await h.start("startup");
	await h.call("read", { path: "~/.ssh/id_ed25519" });
	check("status names the trigger", /SSH directory/.test(h.status() ?? ""), `status=${h.status()}`);
	check(
		"the live taint notify names the trigger and the way out",
		h.notes.some((n) => n.level === "warning" && /SSH directory \(~\/\.ssh\/id_ed25519\) was allowed/.test(n.message) && /\/secret-guard-clear/.test(n.message)),
		JSON.stringify(h.notes),
	);
	await h.select(REMOTE, LOCAL);
	check(
		"the refusal names the trigger",
		h.notes.some((n) => n.level === "error" && /trigger: SSH directory/.test(n.message)),
		JSON.stringify(h.notes),
	);
}
{
	// The replay path attributes too: the reason is the one the transcript's
	// recorded tool call produces, so a resumed session can say what it did.
	const h = harness(agentDirWith(["local-selfhosted"]), REMOTE);
	await h.start("resume", transcriptWithSecret);
	check(
		"a resumed taint attributes the recorded trigger",
		/SSH directory/.test(h.status() ?? "") && h.notes.some((n) => n.level === "error" && /SSH directory/.test(n.message)),
		`status=${h.status()}`,
	);
}
{
	// "Cannot derive" must be attributable as well: the fail-closed branches of
	// taintFromTranscript return a reason string, not `true`.
	const h = harness(agentDirWith(["local-selfhosted"]), LOCAL);
	h.makeTranscriptUnreadable();
	await h.start("resume");
	check(
		"an unreadable transcript taints with a named reason",
		statusTainted(h) && /transcript could not be read/.test(h.status() ?? ""),
		`status=${h.status()}`,
	);
}

console.log("\noperator clear of the taint (issue #204 F3, design doc §12.2)");
{
	const h = harness(agentDirWith(["local-selfhosted"]), LOCAL);
	await h.start("startup");
	check("the guard registers the clear command", typeof h.commands()["secret-guard-clear"]?.handler === "function");
	await h.call("read", { path: "~/.ssh/id_ed25519" });
	h.setConfirm(false);
	await h.runCommand("secret-guard-clear");
	check("a declined confirm keeps the taint", statusTainted(h));
	check(
		"the confirm showed the operator the trigger",
		h.confirmCalls().length === 1 && /SSH directory/.test(h.confirmCalls()[0].message),
		JSON.stringify(h.confirmCalls()),
	);
	h.setConfirm(true);
	await h.runCommand("secret-guard-clear");
	check("a confirmed clear empties the status line", h.status() === undefined);
	check(
		"the clear is reported to the operator",
		h.notes.some((n) => /taint cleared by operator/.test(n.message) && /SSH directory/.test(n.message)),
	);
	await h.select(REMOTE, LOCAL);
	check("and a remote switch is allowed after it", h.model().provider === "remote-hosted");
}
{
	// The clear writes a ledger entry, so it is NOT a launder in the direction that
	// matters: the live readers keep the clear, while compaction -- which uses the
	// conservative arm and ignores clears -- stays transcript-gated, and a resume warns
	// again. The fixture is the persisted session: the transcript it held plus everything
	// the guard wrote to it. Replacing the transcript with the bare fixture would drop the
	// clear and test a state pi cannot produce.
	const h = harness(agentDirWith(["local-selfhosted"]), LOCAL);
	await h.start("startup");
	await h.call("read", { path: "~/.ssh/id_ed25519" });
	h.setConfirm(true);
	await h.runCommand("secret-guard-clear");
	check(
		"the clear is recorded in the ledger, not just in memory",
		h.appended().some((e) => e.customType === "secret-routing.clear"),
		JSON.stringify(h.appended().map((e) => e.customType)),
	);
	await h.start("resume", [...transcriptWithSecret, ...h.appended()]);
	check("a cleared session stays cleared across a resume", !statusTainted(h));
	check(
		"resuming onto a local model does not warn: nothing is about to be sent out",
		!h.notes.some((n) => /read secrets earlier/.test(n.message)),
		JSON.stringify(h.notes.map((n) => n.message)),
	);
	// Now the case the warning exists for: the transcript holds the material and the
	// SELECTED model is remote, so the next request would send it out. A remote answer at
	// the end of the branch is a remote selection on restore (the restored model is the
	// last `model_change` or assistant message, whichever is later), so the harness model
	// has to be remote here or the fixture models a state pi cannot restore into.
	const remoteAnswer = { message: { role: "assistant", provider: "remote-hosted", model: "model-b", content: [] } };
	const persisted = [...transcriptWithSecret, ...h.appended(), remoteAnswer];
	const hr = harness(agentDirWith(["local-selfhosted"]), REMOTE);
	await hr.start("resume", persisted);
	check(
		"a cleared session resumed onto remote warns, because the next request would carry it",
		hr.notes.some((n) => /read secrets earlier/.test(n.message)),
		JSON.stringify(hr.notes.map((n) => n.message)),
	);
	check("and the readers are still cleared by the entry", !statusTainted(hr));
	check(
		"and the heal does not undo the clear",
		hr.appended().length === 0,
		JSON.stringify(hr.appended().map((e) => e.customType)),
	);
}
{
	// Upgrade path: a transcript recorded before the ledger existed has no routing entry,
	// so `sessionTaint` would call it clean and stop gating. The heal appends one entry,
	// once -- a second resume sees it and appends nothing.
	const h = harness(agentDirWith(["local-selfhosted"]), LOCAL);
	await h.start("resume", transcriptWithSecret);
	const first = h.appended().filter((e) => e.customType === "secret-routing.taint").length;
	check("a pre-change transcript is healed on resume", first === 1, JSON.stringify(h.appended()));
	check("and it gates the live readers", statusTainted(h));
	await h.start("resume", [...transcriptWithSecret, ...h.appended()]);
	check(
		"a second resume heals nothing further",
		h.appended().filter((e) => e.customType === "secret-routing.taint").length === 1,
		JSON.stringify(h.appended().map((e) => e.customType)),
	);
}
{
	// Assertion 23's two cases the presence test could not tell apart. A `clear` that
	// predates the shape match must not disable healing forever: that transcript carries an
	// unhealed shape match with no taint entry, so its live readers are off on every later
	// resume. A `clear` that postdates it is the operator's decision, and wins.
	const clearedBefore = [{ type: "custom", customType: "secret-routing.clear", data: {}, id: "c0" }, ...transcriptWithSecret];
	const before = harness(agentDirWith(["local-selfhosted"]), LOCAL);
	await before.start("resume", clearedBefore);
	check(
		"a clear that predates the shape match still heals",
		before.appended().filter((e) => e.customType === "secret-routing.taint").length === 1,
		JSON.stringify(before.appended().map((e) => e.customType)),
	);
	check("and the healed session gates its live readers", statusTainted(before), `status=${before.status()}`);

	const clearedAfter = [...transcriptWithSecret, { type: "custom", customType: "secret-routing.clear", data: {}, id: "c9" }];
	const after = harness(agentDirWith(["local-selfhosted"]), LOCAL);
	await after.start("resume", clearedAfter);
	check(
		"a clear that postdates the shape match is not undone",
		after.appended().length === 0,
		JSON.stringify(after.appended().map((e) => e.customType)),
	);
	check("and that session stays cleared", !statusTainted(after), `status=${after.status()}`);

	// The other bound: when a recorded entry is what the replay keyed on, there is nothing
	// to heal, and appending another would duplicate the taint on every resume.
	const recordedFirst = [
		{ type: "custom", customType: "secret-routing.taint", data: { reason: "a recorded secret-routing taint" }, id: "t0" },
		...transcriptWithSecret,
	];
	const recorded = harness(agentDirWith(["local-selfhosted"]), LOCAL);
	await recorded.start("resume", recordedFirst);
	check(
		"a taint that came from a recorded entry is not healed a second time",
		recorded.appended().length === 0,
		JSON.stringify(recorded.appended().map((e) => e.customType)),
	);
}
{
	// The fold does not replay request shapes, so a *blocked* remote read taints nothing:
	// the assistant's toolCall is in the transcript and no result follows it.
	const h = harness(agentDirWith(["local-selfhosted"]), REMOTE);
	await h.start("startup");
	const blocked = await h.call("read", { path: "~/.ssh/id_ed25519" });
	check("a remote secret read is blocked", blocked !== undefined);
	check("and it does not taint the session", !statusTainted(h) && h.appended().length === 0, JSON.stringify(h.appended()));
}
{
	// The revert target has to survive a resume now that it lives in the entry: today's
	// module variable was reset to undefined on every session_start.
	const h = harness(agentDirWith(["local-selfhosted"]), LOCAL);
	await h.start("startup");
	await h.call("read", { path: "~/.ssh/id_ed25519" });
	await h.start("resume", [...transcriptWithSecret, ...h.appended()]);
	await h.select(REMOTE);
	check(
		"the revert target is recovered from the entry after a resume",
		h.model().provider === "local-selfhosted",
		h.model().provider,
	);
}
{
	const h = harness(agentDirWith(["local-selfhosted"]), LOCAL);
	await h.start("startup");
	await h.runCommand("secret-guard-clear");
	check(
		"clearing a clean session is a no-op that skips the confirm",
		h.status() === undefined && h.confirmCalls().length === 0 && h.notes.some((n) => /not tainted/.test(n.message)),
	);
}
{
	// The harness defaults to hasUI: true, so nothing else exercises the
	// non-interactive branch -- and an inverted check here would clear the taint
	// without any confirm. Pinned: without a UI the clear fails closed.
	const h = harness(agentDirWith(["local-selfhosted"]), LOCAL);
	await h.start("startup");
	await h.call("read", { path: "~/.ssh/id_ed25519" });
	h.ctx.hasUI = false;
	await h.runCommand("secret-guard-clear");
	check(
		"a clear without a UI fails closed: taint kept, no confirm, operator told",
		statusTainted(h) &&
			h.confirmCalls().length === 0 &&
			h.notes.some((n) => n.level === "error" && /cannot clear the taint/.test(n.message)),
		`status=${h.status()}`,
	);
}

console.log("\nthe AGENTS.md external-auth probe taints by decision (issue #204 F2)");
{
	// Decision (design doc §9 bullet 5, §12): KEEP the taint. `coder external-auth
	// access-token` prints a token on success, and the guard reads command text --
	// it cannot verify the AGENTS.md form captures it into $OUT instead of letting
	// it print. Attribution plus the operator clear defuse the cost; allowlisting
	// a shape the guard cannot verify would be unenforceable trust. Pinned so a
	// future edit does not silently allowlist the probe.
	const h = harness(agentDirWith(["local-selfhosted"]), LOCAL);
	await h.start("startup");
	const probe = 'OUT=$(coder external-auth access-token github 2>/dev/null); rc=$?; echo "rc=$rc len=${#OUT}"';
	check(
		"the prescribed probe form runs under a local provider",
		(await h.call("bash", { command: probe })) === undefined,
	);
	check(
		"and it taints, attributed to the credential-fetch rule",
		statusTainted(h) && /credential fetch/.test(h.status() ?? ""),
		`status=${h.status()}`,
	);
}
{
	const h = harness(agentDirWith(["local-selfhosted"]), REMOTE);
	await h.start("startup");
	check(
		"under a remote provider the probe is blocked outright",
		(await h.call("bash", { command: "coder external-auth access-token github" })) !== undefined,
	);
}

console.log("\ncompaction summarizer is taint-aware");
{
	// The summarizer imports the guard's taintFromTranscript and providerIsLocal by
	// relative path -- this block is what proves that cross-import resolves and
	// behaves. providerIsLocal and localProviderInfo read models.json, so
	// PI_CODING_AGENT_DIR has to point at a directory that declares a local provider;
	// left alone it would read whoever is running the tests' real
	// ~/.pi/agent/models.json and the verdict would depend on the machine.
	const sumDir = agentDirWith(["llm01-halogen"]);
	const sumDirMulti = agentDirWith(["llm01-halogen", "llm01-halogen-public", "local-omlx"]);
	const sumDirEmpty = agentDirWith([]);
	const sumDirUnreadable = agentDirWith(null);
	// Restored no matter how this block exits: a throw from an assertion helper or a
	// stub must not leave sumDir exported to whatever runs after this block.
	const savedPiDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = sumDir;
	try {

		// Shapes taken from what the flake actually declares. Catalog order does not
		// decide the order tried -- the summarizer iterates SUMMARIZERS and looks each
		// candidate up -- so the sequence is pinned explicitly below, not inferred here.
		const HAL = { provider: "llm01-halogen", id: "halogen-qwen3.8-flash-next", baseUrl: "http://192.168.0.29:8731/v1", contextWindow: 262144 };
		const HAL_PUB = { provider: "llm01-halogen-public", id: "halogen-qwen3.8-flash-next", baseUrl: "https://llm.titan.arrieta.eu/v1", contextWindow: 262144 };
		const OMLX = { provider: "local-omlx", id: "Ornith-1.5-35B-A3B-MLX-6bit", baseUrl: "http://127.0.0.1:8000/v1", contextWindow: 65000 };
		const SUM_LOCAL = HAL;
		const SUM_REMOTE = { provider: "remote-hosted", id: "model-b", baseUrl: "https://remote.test/v1", contextWindow: 1000000 };
		const REMOTE_CANDS = [
			{ provider: "openrouter", id: "deepseek/deepseek-v4.1-flash-1017", baseUrl: "https://openrouter.ai/api/v1", contextWindow: 1000000 },
			{ provider: "openrouter", id: "deepseek/deepseek-v4.1-flash", baseUrl: "https://openrouter.ai/api/v1", contextWindow: 1000000 },
			{ provider: "opencode-go", id: "glm-5.3", baseUrl: "https://opencode.test/v1", contextWindow: 200000 },
			{ provider: "opencode-go", id: "kimi-k3", baseUrl: "https://opencode.test/v1", contextWindow: 200000 },
		];
		const HAL_REF = "llm01-halogen/halogen-qwen3.8-flash-next";

		// Loaded through a stub `compact`, so this block can drive the summarization call
		// itself. The default refuses loudly and records the attempt: a test that forgets
		// to install a behaviour throws instead of reaching a socket, and since
		// tryCandidate catches that throw, the recorded call is what keeps a reached stub
		// from passing as just another candidate that did not answer.
		const summarizer = await loadSummarizer();
		const handlers = {};
		summarizer({ on: (name, fn) => { handlers[name] = fn; } });
		let compactCalls = [];
		const noCompact = () => {
			compactCalls = [];
			globalThis.__piCompactStub = async (...args) => {
				compactCalls.push(`${args[1].provider}/${args[1].id}`);
				throw new Error("stub: compact must not be reached by this test");
			};
		};
		const compactWith = (impl) => {
			compactCalls = [];
			globalThis.__piCompactStub = async (...args) => {
				compactCalls.push(`${args[1].provider}/${args[1].id}`);
				return impl(...args);
			};
		};
		noCompact();

		const controller = new AbortController();
		const event = { preparation: { tokensBefore: 1234 }, customInstructions: undefined, signal: controller.signal };

		/**
		 * A compaction context. `catalog` is the whole model registry as the extension sees
		 * it: getAll() returns it and find() answers from the same list, because in the
		 * real registry both read one live catalogue (core/model-registry.js). A stub where
		 * the two disagree exercises a state that cannot occur -- and it was exactly the
		 * state that let a tainted fall-through pass as a success. `findMiss` reproduces
		 * the one real way they can disagree: a dynamic provider republishing its list
		 * between the two calls. `authOk` lists the refs whose auth resolves; anything
		 * else is told "no auth", the ordinary case on a machine not logged into that
		 * provider.
		 */
		const mkCtx = (entries, { projected = undefined, model = SUM_LOCAL, catalog = [HAL], authOk = null, findMiss = false } = {}) => {
			const registryCalls = [];
			const authCalls = [];
			const notes = [];
			const ok = authOk === null ? catalog.map((m) => `${m.provider}/${m.id}`) : authOk;
			const ctx = {
				cwd: "/home/operator/project",
				model,
				sessionManager: {
					getEntries: () => entries,
					getBranch: () => entries,
					getLeafId: () => null,
					buildContextEntries: () => projected ?? entries,
				},
				modelRegistry: {
					find: (p, id) => {
						const ref = `${p}/${id}`;
						registryCalls.push(ref);
						return findMiss ? undefined : catalog.find((m) => m.provider === p && m.id === id);
					},
					getAll: () => catalog,
					getApiKeyAndHeaders: async (m) => {
						const ref = `${m.provider}/${m.id}`;
						authCalls.push(ref);
						return ok.includes(ref) ? { ok: true, apiKey: "stub-key", headers: {} } : { ok: false, error: "stub: no auth" };
					},
				},
				ui: { notify: (message, level) => notes.push({ level, message }) },
			};
			return { ctx, registryCalls, authCalls, notes };
		};
		const messages = (c) => JSON.stringify(c.notes.map((n) => n.message));

		// Tainted, selected model local: Pi's own summarizer runs, on the local model.
		const taintedLocal = mkCtx(transcriptWithSecret);
		const rTaintedLocal = await handlers.session_before_compact(event, taintedLocal.ctx);
		check(
			"tainted session with a local model tries no remote summarizer",
			taintedLocal.registryCalls.length === 0 && rTaintedLocal === undefined,
			JSON.stringify(taintedLocal.registryCalls),
		);
		check("and the operator is told why", taintedLocal.notes.some((n) => /secret/i.test(n.message)));
		check(
			"and told what triggered it",
			taintedLocal.notes.some((n) => /SSH directory/.test(n.message)),
			JSON.stringify(taintedLocal.notes),
		);

		// Tainted, selected model REMOTE, local summarizer works: the handler names a
		// local model and summarizes with it -- the remedy the guard otherwise only tells
		// the operator to apply by hand. The remote summarizers must never be offered a
		// tainted transcript, not even to be rejected on auth.
		compactWith(async () => ({ summary: "local summary", firstKeptEntryId: "e1", tokensBefore: 1234 }));
		const taintedRemote = mkCtx(transcriptWithSecret, { model: SUM_REMOTE });
		const rTaintedRemote = await handlers.session_before_compact(event, taintedRemote.ctx);
		check(
			"tainted session with a remote model summarizes with the local one",
			rTaintedRemote?.compaction?.summary === "local summary",
			JSON.stringify(rTaintedRemote),
		);
		check("and only the local model is asked to summarize", JSON.stringify(compactCalls) === JSON.stringify([HAL_REF]), JSON.stringify(compactCalls));
		check(
			"and no remote summarizer is even probed",
			taintedRemote.registryCalls.length === 1 && taintedRemote.registryCalls[0] === HAL_REF,
			JSON.stringify(taintedRemote.registryCalls),
		);
		check(
			"and the intervention attributes the trigger",
			taintedRemote.notes.some((n) => /SSH directory/.test(n.message)),
			JSON.stringify(taintedRemote.notes),
		);

		// Design assertion 16, on the arm the summarizer actually uses. Every other fixture
		// here is shape-replay, so without this the ledger entry the detector writes could
		// stop gating compaction and nothing in the suite would notice.
		const ledgerTaint = [{ type: "custom", customType: "secret-routing.taint", data: { reason: "the private-key signal in a read result" } }];
		const detectorTaint = mkCtx(ledgerTaint, { model: SUM_REMOTE });
		const rDetectorTaint = await handlers.session_before_compact(event, detectorTaint.ctx);
		// The attribution is part of the predicate, not decoration: an untainted session also
		// asks the local model to summarize (it is the first candidate), so the summary alone
		// would pass either way.
		check(
			"a detector-only taint goes local at compaction",
			rDetectorTaint?.compaction?.summary === "local summary" &&
				detectorTaint.notes.some((n) => /private-key signal/.test(n.message)),
			JSON.stringify({ r: rDetectorTaint, notes: detectorTaint.notes.map((n) => n.message) }),
		);
		check(
			"and it attributes the recorded reason",
			detectorTaint.notes.some((n) => /private-key signal/.test(n.message)),
			messages(detectorTaint),
		);
		// The asymmetry the two arms exist for: the conservative arm ignores a clear, so an
		// operator's false-positive clear cannot un-gate compaction while the transcript
		// still holds the material. Same predicate shape, for the same reason.
		const ledgerCleared = [...ledgerTaint, { type: "custom", customType: "secret-routing.clear", data: {} }];
		const clearedCompact = mkCtx(ledgerCleared, { model: SUM_REMOTE });
		const rCleared = await handlers.session_before_compact(event, clearedCompact.ctx);
		check(
			"a cleared session is still gated at compaction",
			rCleared?.compaction?.summary === "local summary" &&
				clearedCompact.notes.some((n) => /private-key signal/.test(n.message)),
			JSON.stringify({ r: rCleared, notes: clearedCompact.notes.map((n) => n.message) }),
		);

		// The rule that makes the above safe. A local attempt that does not hand back a
		// summary must NOT fall through: returning undefined lets Pi run its default
		// summarizer, which uses the selected model -- remote here, in a session that has
		// read secrets. Every one of these was a leak before the cancel was put back.
		const deadLocal = [
			["the call throws", { catalog: [HAL] }, async () => { throw new Error("ECONNREFUSED 192.168.0.29:8731"); }],
			["the call returns no summary", { catalog: [HAL] }, async () => ({ summary: "   ", firstKeptEntryId: "e1", tokensBefore: 1234 })],
			["auth does not resolve", { catalog: [HAL], authOk: [] }, null],
			["the model is not in the catalog", { catalog: [HAL], findMiss: true }, null],
		];
		for (const [name, opts, impl] of deadLocal) {
			if (impl) compactWith(impl);
			else noCompact();
			const c = mkCtx(transcriptWithSecret, { model: SUM_REMOTE, ...opts });
			const r = await handlers.session_before_compact(event, c.ctx);
			check(
				`tainted + remote cancels when ${name}`,
				r?.cancel === true,
				JSON.stringify({ r, calls: c.registryCalls, notes: c.notes.map((n) => n.message) }),
			);
			check(
				`and says nothing is summarized when ${name}`,
				// The auth-miss and find-miss rows (no `impl`) cancel before any candidate,
				// so the refusing stub must never be hit: a recorded call there would be the
				// fall-through the cancel exists to prevent, disguised as "did not answer".
				c.notes.some((n) => /nothing is summarized/i.test(n.message) && /SSH directory/.test(n.message)) && (impl || compactCalls.length === 0),
				messages(c),
			);
		}

		// pi swallows a handler exception and returns no result, so a throw is not a
		// refusal -- on a tainted session it has to be answered as one here.
		const thrower = mkCtx(transcriptWithSecret, { model: SUM_REMOTE });
		thrower.ctx.modelRegistry.getAll = () => {
			throw new Error("registry exploded");
		};
		const rThrow = await handlers.session_before_compact(event, thrower.ctx);
		check("a summarizer that throws on a tainted session cancels", rThrow?.cancel === true, JSON.stringify(rThrow));

		// No local provider is the one state left that refuses without trying anything,
		// and its two causes need different explanations or the operator is sent to fix
		// the wrong thing.
		for (const [dir, name, reason] of [
			[sumDirEmpty, "declares no local provider", /declares no local provider/i],
			[sumDirUnreadable, "models.json is unreadable", /could not be read/i],
		]) {
			process.env.PI_CODING_AGENT_DIR = dir;
			try {
				const c = mkCtx(transcriptWithSecret, { model: SUM_REMOTE });
				const r = await handlers.session_before_compact(event, c.ctx);
				check(
					`tainted + remote + ${name} cancels`,
					r?.cancel === true && c.registryCalls.length === 0,
					JSON.stringify({ r, calls: c.registryCalls }),
				);
				check(`and names the real reason for ${name}`, c.notes.some((n) => /secret/i.test(n.message) && reason.test(n.message)), messages(c));
			} finally {
				process.env.PI_CODING_AGENT_DIR = sumDir;
			}
		}

		// Same for a secret reached through the grep gate rather than read.
		const grepTainted = mkCtx(transcriptWithGrepSecret);
		const rGrep = await handlers.session_before_compact(event, grepTainted.ctx);
		check("grep-tainted session also stays off the remote summarizers", grepTainted.registryCalls.length === 0 && rGrep === undefined);

		// A read an earlier compaction summarized away: invisible to the retained
		// projection, present in the raw transcript -- and the summary may carry the
		// secret, so this session must not be summarized remotely either.
		const compacted = mkCtx(transcriptWithSecret, {
			projected: [{ message: { role: "user", content: "[summary] read the key" } }],
		});
		const rCompacted = await handlers.session_before_compact(event, compacted.ctx);
		check("a compacted-away read keeps the summarizer local", compacted.registryCalls.length === 0 && rCompacted === undefined);

		// A clean session tries every candidate in order and ends with the local model, so
		// a remote outage cannot strand it. Nothing answers here, so it still falls
		// through -- but only after the local model has been given the chance.
		const cleanCatalog = [...REMOTE_CANDS, HAL];
		const clean = mkCtx(transcriptClean, { model: SUM_REMOTE, catalog: cleanCatalog, authOk: [] });
		const rClean = await handlers.session_before_compact(event, clean.ctx);
		// The whole sequence, not just its head: a swap across the OpenRouter/opencode-go
		// boundary moves the default route onto the other retention mechanism, and an
		// index-0 check alone would let it through silently.
		check(
			"clean session tries the remote candidates in SUMMARIZERS order, OpenRouter deepseek first",
			JSON.stringify(clean.registryCalls) ===
				JSON.stringify([
					"openrouter/deepseek/deepseek-v4.1-flash-1017",
					"openrouter/deepseek/deepseek-v4.1-flash",
					"opencode-go/glm-5.3",
					"opencode-go/kimi-k3",
					HAL_REF,
				]),
			JSON.stringify(clean.registryCalls),
		);
		check("and ends with the local model", clean.registryCalls[clean.registryCalls.length - 1] === HAL_REF, JSON.stringify(clean.registryCalls));
		check("and falls through to Pi only when nothing answers", rClean === undefined && clean.registryCalls.length === 5, JSON.stringify(clean.registryCalls));
		check(
			"and says so, naming what failed, instead of going silent",
			clean.notes.some((n) => /no summarizer answered/.test(n.message) && /stub: no auth/.test(n.message)),
			messages(clean),
		);
		check(
			"and names the model Pi is about to try, which may be the dead one",
			clean.notes.some((n) => /Pi will summarize with remote-hosted\/model-b/.test(n.message)),
			messages(clean),
		);

		// The outage that motivated this, reproduced end to end: every candidate is in the
		// catalogue, every one resolves auth (getApiKeyAndHeaders does not validate a key),
		// and every call comes back with the real error -- 429 weekly cap, 401 expired key,
		// and a local endpoint that is not answering. The operator has to be able to see all
		// of it from the final notify alone, including the local one at the end.
		const outageErrors = {
			"opencode-go/glm-5.3": "429 GoUsageLimitError",
			"opencode-go/kimi-k3": "429 GoUsageLimitError",
			"openrouter/deepseek/deepseek-v4.1-flash-1017": "401 User not found",
			"openrouter/deepseek/deepseek-v4.1-flash": "401 User not found",
			[HAL_REF]: "ECONNREFUSED 192.168.0.29:8731",
		};
		compactWith(async (_preparation, model) => {
			throw new Error(outageErrors[`${model.provider}/${model.id}`] ?? "stub: unexpected candidate");
		});
		const deadAuth = mkCtx(transcriptClean, { model: SUM_REMOTE, catalog: cleanCatalog });
		const rOutage = await handlers.session_before_compact(event, deadAuth.ctx);
		check(
			"a dead key is named in the final notify, not just in the per-candidate one",
			deadAuth.notes.some(
				(n) => /no summarizer answered/.test(n.message) && /429 GoUsageLimitError/.test(n.message) && /401 User not found/.test(n.message),
			),
			messages(deadAuth),
		);
		check(
			"and the local candidate survives into it",
			deadAuth.notes.some((n) => /no summarizer answered/.test(n.message) && n.message.includes(HAL_REF)),
			messages(deadAuth),
		);
		check("and a clean session still falls through to Pi", rOutage === undefined);

		// A clean session whose selected model is local must not be handed that model to
		// try, only for Pi to try it again -- on llm01's four KV slots that is a wasted one.
		const cleanLocal = mkCtx(transcriptClean, { model: HAL, catalog: cleanCatalog, authOk: [] });
		const rCleanLocal = await handlers.session_before_compact(event, cleanLocal.ctx);
		check(
			"clean session does not re-try the selected local model",
			rCleanLocal === undefined && !cleanLocal.registryCalls.includes(HAL_REF),
			JSON.stringify(cleanLocal.registryCalls),
		);

		// Which local model goes first is a security-relevant choice, not a cosmetic one:
		// a plain name sort put the public WAN route ahead of the LAN route and ahead of
		// loopback. Biggest context first (a model that cannot hold the preparation cannot
		// summarize it), then the route that stays inside the network.
		process.env.PI_CODING_AGENT_DIR = sumDirMulti;
		try {
			const ordered = mkCtx(transcriptWithSecret, { model: SUM_REMOTE, catalog: [OMLX, HAL_PUB, HAL], authOk: [] });
			await handlers.session_before_compact(event, ordered.ctx);
			check(
				"local candidates are ordered biggest-context first, LAN before public before loopback-small",
				JSON.stringify(ordered.registryCalls) ===
					JSON.stringify([HAL_REF, "llm01-halogen-public/halogen-qwen3.8-flash-next", "local-omlx/Ornith-1.5-35B-A3B-MLX-6bit"]),
				JSON.stringify(ordered.registryCalls),
			);
		} finally {
			process.env.PI_CODING_AGENT_DIR = sumDir;
		}

		// A candidate the catalog does have is the one auth is asked for -- the loop
		// gates on find() before spending an auth resolution on it, and the order in
		// SUMMARIZERS is the order tried.
		const oneAnswer = mkCtx(transcriptClean, {
			model: SUM_REMOTE,
			catalog: [{ provider: "openrouter", id: "deepseek/deepseek-v4.1-flash", baseUrl: "https://openrouter.ai/api/v1", contextWindow: 1000000 }],
			authOk: ["openrouter/deepseek/deepseek-v4.1-flash"],
		});
		// Installed explicitly: the outage stub above would otherwise serve here, making
		// the fall-through below pass for the wrong reason.
		compactWith(async () => {
			throw new Error("401 User not found");
		});
		const rAnswer = await handlers.session_before_compact(event, oneAnswer.ctx);
		check(
			"only a catalogued candidate is asked for auth",
			JSON.stringify(oneAnswer.authCalls) === JSON.stringify(["openrouter/deepseek/deepseek-v4.1-flash"]),
			JSON.stringify(oneAnswer.authCalls),
		);
		check("and a throwing summarizer still falls through to Pi", rAnswer === undefined);

		// An aborted compaction is left alone, and a summarization that comes back aborted
		// does not throw -- pi only turns stopReason "error" and "length" into exceptions,
		// so an empty summary would otherwise be persisted over the turns it failed to
		// summarize.
		const aborted = new AbortController();
		aborted.abort();
		const abortedCtx = mkCtx(transcriptClean);
		const rAborted = await handlers.session_before_compact({ ...event, signal: aborted.signal }, abortedCtx.ctx);
		check("an already-aborted compaction is left alone", rAborted === undefined && abortedCtx.registryCalls.length === 0, JSON.stringify(abortedCtx.registryCalls));
		compactWith(async () => ({ summary: "", firstKeptEntryId: "e1", tokensBefore: 1234 }));
		const cleanEmpty = mkCtx(transcriptClean, { model: SUM_REMOTE, catalog: [HAL] });
		const rEmpty = await handlers.session_before_compact(event, cleanEmpty.ctx);
		check("a summarizer that returns no summary does not produce a compaction", rEmpty === undefined && compactCalls.length === 1, JSON.stringify({ rEmpty, compactCalls }));

		// Chunked local summarization. A tainted session selected on a 1M remote model
		// can produce a summarization input larger than the local candidate's window
		// (measured 2026-12-15: a 957k-token context serialized to 318,313 tokens
		// against halogen's 262,144). Handing that to the candidate is a guaranteed 400,
		// so the candidate must be called once per chunk, each chunk's summary chained
		// as the next chunk's previousSummary, and the file list appended once.
		// HAL's fit budget is 262144 - 16384 - 4096 - 4096 - max(8192, 262144/4) =
		// 172032 tokens; ten messages of ~100k chars are ~25k tokens each, so six fit
		// in chunk one and the last four open chunk two.
		const bigPrep = () => ({
			firstKeptEntryId: "keep-me",
			messagesToSummarize: Array.from({ length: 10 }, (_, i) => ({ role: "user", content: `m${i}:` + "x".repeat(100_000) })),
			turnPrefixMessages: [],
			isSplitTurn: false,
			tokensBefore: 1_000_010,
			fileOps: { read: new Set(["read.md"]), written: new Set(["w.md"]), edited: new Set(["e.md"]) },
			settings: { enabled: true, reserveTokens: 26214, keepRecentTokens: 20000 },
		});
		const bigEvent = { ...event, preparation: bigPrep() };
		const chunkPreps = [];
		compactWith(async (preparation) => {
			chunkPreps.push(preparation);
			return {
				summary: `S${chunkPreps.length}`,
				firstKeptEntryId: preparation.firstKeptEntryId,
				tokensBefore: preparation.tokensBefore,
				usage: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 12 },
			};
		});
		const chunked = mkCtx(transcriptWithSecret, { model: SUM_REMOTE });
		const rChunked = await handlers.session_before_compact(bigEvent, chunked.ctx);
		check(
			"an input too big for the local candidate is summarized in chunks",
			compactCalls.length === 2 && rChunked?.compaction?.summary === "S2",
			JSON.stringify({ calls: compactCalls.length, summary: rChunked?.compaction?.summary }),
		);
		check(
			"and each chunk's summary is the next chunk's previousSummary",
			chunkPreps.length === 2 && chunkPreps[0].previousSummary === undefined && chunkPreps[1].previousSummary === "S1",
			JSON.stringify(chunkPreps.map((p) => p.previousSummary)),
		);
		check(
			"and only the last chunk carries the file operations",
			chunkPreps.length === 2 &&
				chunkPreps[0].fileOps.read.size === 0 && chunkPreps[0].fileOps.written.size === 0 && chunkPreps[0].fileOps.edited.size === 0 &&
				chunkPreps[1].fileOps.read.has("read.md") && chunkPreps[1].fileOps.written.has("w.md") && chunkPreps[1].fileOps.edited.has("e.md"),
			JSON.stringify(chunkPreps.map((p) => [...p.fileOps.read, ...p.fileOps.written, ...p.fileOps.edited])),
		);
		check(
			"and the chunks partition the messages in order",
			chunkPreps.length === 2 &&
				JSON.stringify(chunkPreps[0].messagesToSummarize.map((m) => m.content.slice(0, 2))) === JSON.stringify(["m0", "m1", "m2", "m3", "m4", "m5"]) &&
				JSON.stringify(chunkPreps[1].messagesToSummarize.map((m) => m.content.slice(0, 2))) === JSON.stringify(["m6", "m7", "m8", "m9"]),
			JSON.stringify(chunkPreps.map((p) => p.messagesToSummarize.map((m) => m.content.slice(0, 2)))),
		);
		check(
			"and the compaction keeps the preparation's boundary",
			rChunked?.compaction?.firstKeptEntryId === "keep-me" && rChunked?.compaction?.tokensBefore === 1_000_010,
			JSON.stringify(rChunked?.compaction),
		);
		check(
			"and usage is summed across the chunks",
			rChunked?.compaction?.usage?.input === 20 && rChunked?.compaction?.usage?.totalTokens === 24,
			JSON.stringify(rChunked?.compaction?.usage),
		);
		check(
			"and the operator is told it is chunking",
			chunked.notes.some((n) => /chunks/.test(n.message)),
			messages(chunked),
		);

		// The other side: a preparation that fits goes in one call, untouched -- the
		// chunking must not re-cut what already fits.
		const smallPrep = { ...bigPrep(), messagesToSummarize: [{ role: "user", content: "short" }, { role: "user", content: "brief" }] };
		chunkPreps.length = 0;
		compactWith(async (preparation) => {
			chunkPreps.push(preparation);
			return { summary: "whole", firstKeptEntryId: preparation.firstKeptEntryId, tokensBefore: preparation.tokensBefore };
		});
		const small = mkCtx(transcriptWithSecret, { model: SUM_REMOTE });
		const rSmall = await handlers.session_before_compact({ ...event, preparation: smallPrep }, small.ctx);
		check(
			"a preparation that fits is summarized in one call",
			compactCalls.length === 1 && rSmall?.compaction?.summary === "whole" && chunkPreps.length === 1 && chunkPreps[0].messagesToSummarize.length === 2 &&
				!small.notes.some((n) => /chunks/.test(n.message)),
			JSON.stringify({ calls: compactCalls.length, preps: chunkPreps.length }),
		);

		// A tainted session whose SELECTED model is local but cannot hold the input:
		// handing that back to Pi would be handing back the same 400, so the extension
		// chunks across the selected model instead of returning undefined.
		chunkPreps.length = 0;
		compactWith(async (preparation) => {
			chunkPreps.push(preparation);
			return { summary: `L${chunkPreps.length}`, firstKeptEntryId: preparation.firstKeptEntryId, tokensBefore: preparation.tokensBefore };
		});
		const localOversized = mkCtx(transcriptWithSecret, { model: HAL });
		const rLocalOversized = await handlers.session_before_compact(bigEvent, localOversized.ctx);
		check(
			"a tainted session with an oversized local selection is chunked, not handed back to Pi",
			rLocalOversized?.compaction?.summary === "L2" && compactCalls.length === 2,
			JSON.stringify({ summary: rLocalOversized?.compaction?.summary, calls: compactCalls }),
		);

		// A chunk that does not answer fails the whole candidate -- and on a tainted
		// remote session that means cancel, not a partial compaction carried onward.
		let chunkNo = 0;
		compactWith(async () => {
			chunkNo += 1;
			return chunkNo === 1
				? { summary: "S1", firstKeptEntryId: "keep-me", tokensBefore: 1 }
				: { summary: "   ", firstKeptEntryId: "keep-me", tokensBefore: 1 };
		});
		const chunkFail = mkCtx(transcriptWithSecret, { model: SUM_REMOTE });
		const rChunkFail = await handlers.session_before_compact(bigEvent, chunkFail.ctx);
		check(
			"a chunk that returns no summary fails the candidate and cancels a tainted compaction",
			rChunkFail?.cancel === true && chunkFail.notes.some((n) => /nothing is summarized/.test(n.message)),
			JSON.stringify({ r: rChunkFail, notes: chunkFail.notes.map((n) => n.message) }),
		);

		// When the chunked attempt against the LOCAL selection fails, the cancel
		// wording must not claim the selected model is remote -- the selection is
		// exactly local, and the cancel is because nothing can hold the input.
		compactWith(async () => {
			throw new Error("stub: endpoint down");
		});
		const localDown = mkCtx(transcriptWithSecret, { model: HAL });
		const rLocalDown = await handlers.session_before_compact(bigEvent, localDown.ctx);
		check(
			"a failed chunked attempt on a local selection cancels with honest wording",
			rLocalDown?.cancel === true &&
				localDown.notes.some((n) => /does not fit .* and the chunked summarizer did not answer/.test(n.message)) &&
				!localDown.notes.some((n) => /is remote/.test(n.message)),
			JSON.stringify(localDown.notes.map((n) => n.message)),
		);

		// The oversized selection is not the only local chance: once chunking makes
		// any local candidate viable for the input, the host's other local models
		// must be tried before cancelling. HAL and HAL2 share the window and rank;
		// the selection (q < s by key) leads, HAL2 follows.
		const HAL2 = { provider: "llm01-halogen", id: "halogen-second", baseUrl: "http://192.168.0.29:8731/v1", contextWindow: 262144 };
		let fallNo = 0;
		compactWith(async (preparation) => {
			fallNo += 1;
			if (fallNo === 1) throw new Error("stub: selection down");
			return { summary: `F${fallNo}`, firstKeptEntryId: preparation.firstKeptEntryId, tokensBefore: preparation.tokensBefore };
		});
		const multiLocal = mkCtx(transcriptWithSecret, { model: HAL, catalog: [HAL, HAL2] });
		const rMulti = await handlers.session_before_compact(bigEvent, multiLocal.ctx);
		check(
			"a failed chunked selection falls through to the host's other local models",
			rMulti?.compaction?.summary === "F3" && compactCalls.length === 3,
			JSON.stringify({ summary: rMulti?.compaction?.summary, calls: compactCalls }),
		);

		// The combined usage is persisted into the compaction entry, and pi's
		// addUsageToTotals dereferences usage.cost.total unconditionally on every
		// footer render -- a combined usage without the required cost object
		// crash-loops the session for the rest of its life. The stub must therefore
		// carry a realistic pi usage, and the sum must keep and sum cost.
		const costUsage = (n) => ({ input: 10 * n, output: 2 * n, cacheRead: 0, cacheWrite: 0, totalTokens: 12 * n, cost: { input: n, output: 2 * n, cacheRead: 0, cacheWrite: 0, total: 3 * n, totalFromProvider: true } });
		chunkPreps.length = 0;
		compactWith(async (preparation) => {
			chunkPreps.push(preparation);
			return {
				summary: `C${chunkPreps.length}`,
				firstKeptEntryId: preparation.firstKeptEntryId,
				tokensBefore: preparation.tokensBefore,
				usage: costUsage(chunkPreps.length),
				details: { readFiles: [], modifiedFiles: ["w.md"] },
			};
		});
		const costCtx = mkCtx(transcriptWithSecret, { model: SUM_REMOTE });
		const rCost = await handlers.session_before_compact(bigEvent, costCtx.ctx);
		check(
			"the combined usage keeps and sums the required cost object",
			rCost?.compaction?.usage?.cost?.total === 9 && rCost?.compaction?.usage?.cost?.totalFromProvider === true &&
				rCost?.compaction?.usage?.cost?.input === 3 && rCost?.compaction?.usage?.input === 30,
			JSON.stringify(rCost?.compaction?.usage),
		);
		check(
			"and the last chunk's details survive the chunking",
			JSON.stringify(rCost?.compaction?.details) === JSON.stringify({ readFiles: [], modifiedFiles: ["w.md"] }),
			JSON.stringify(rCost?.compaction?.details),
		);

		// A previous compaction's summary must chain into chunk 1 -- dropping it would
		// silently amnesiate everything an earlier /compact had already summarized.
		const priorPrep = { ...bigPrep(), previousSummary: "PRIOR-SUMMARY" };
		chunkPreps.length = 0;
		compactWith(async (preparation) => {
			chunkPreps.push(preparation);
			return { summary: `P${chunkPreps.length}`, firstKeptEntryId: preparation.firstKeptEntryId, tokensBefore: preparation.tokensBefore };
		});
		const priorCtx = mkCtx(transcriptWithSecret, { model: SUM_REMOTE });
		await handlers.session_before_compact({ ...event, preparation: priorPrep }, priorCtx.ctx);
		check(
			"a previous compaction's summary chains into the first chunk",
			chunkPreps.length === 2 && chunkPreps[0].previousSummary === "PRIOR-SUMMARY" && chunkPreps[1].previousSummary === "P1",
			JSON.stringify(chunkPreps.map((p) => p.previousSummary)),
		);

		// An abort between chunks stops the chunking; on a tainted session the answer
		// is still cancel, never a partial compaction carried onward.
		const abortController = new AbortController();
		let abortChunkNo = 0;
		compactWith(async () => {
			abortChunkNo += 1;
			if (abortChunkNo === 1) abortController.abort();
			return { summary: "A1", firstKeptEntryId: "keep-me", tokensBefore: 1 };
		});
		const abortCtx = mkCtx(transcriptWithSecret, { model: SUM_REMOTE });
		const rAbort = await handlers.session_before_compact({ ...event, preparation: bigPrep(), signal: abortController.signal }, abortCtx.ctx);
		check(
			"an abort between chunks stops the chunking and cancels",
			rAbort?.cancel === true && compactCalls.length === 1,
			JSON.stringify({ r: rAbort, calls: compactCalls.length }),
		);

		// A candidate that declares no contextWindow cannot be sized, so it is never
		// chunked -- it gets the single call it got before chunking existed.
		const HAL_NOWIN = { provider: "llm01-halogen", id: "halogen-nowin", baseUrl: "http://192.168.0.29:8731/v1" };
		chunkPreps.length = 0;
		compactWith(async (preparation) => {
			chunkPreps.push(preparation);
			return { summary: "W1", firstKeptEntryId: preparation.firstKeptEntryId, tokensBefore: preparation.tokensBefore };
		});
		const nowinCtx = mkCtx(transcriptWithSecret, { model: SUM_REMOTE, catalog: [HAL_NOWIN] });
		const rNowin = await handlers.session_before_compact(bigEvent, nowinCtx.ctx);
		check(
			"a candidate with no declared window is never chunked",
			compactCalls.length === 1 && rNowin?.compaction?.summary === "W1" && !nowinCtx.notes.some((n) => /chunks/.test(n.message)),
			JSON.stringify({ calls: compactCalls.length, notes: nowinCtx.notes.map((n) => n.message) }),
		);

		// A window too small to leave a positive budget after the reserves (30000 -
		// 24576 - 8192 < 0) must not be packed one-doomed-call-per-message: that
		// multiplies the per-call timeout bound for nothing and can cancel a
		// compaction Pi would have won in one call.
		const HAL_TINY = { provider: "llm01-halogen", id: "halogen-tiny", baseUrl: "http://192.168.0.29:8731/v1", contextWindow: 30000 };
		chunkPreps.length = 0;
		compactWith(async (preparation) => {
			chunkPreps.push(preparation);
			return { summary: "T1", firstKeptEntryId: preparation.firstKeptEntryId, tokensBefore: preparation.tokensBefore };
		});
		const tinyCtx = mkCtx(transcriptWithSecret, { model: SUM_REMOTE, catalog: [HAL_TINY] });
		const rTiny = await handlers.session_before_compact(bigEvent, tinyCtx.ctx);
		check(
			"a window too small to chunk gets one call, not a per-message storm",
			compactCalls.length === 1 && rTiny?.compaction?.summary === "T1" && !tinyCtx.notes.some((n) => /chunks/.test(n.message)),
			JSON.stringify({ calls: compactCalls.length, notes: tinyCtx.notes.map((n) => n.message) }),
		);
		noCompact();
		const tinyLocal = mkCtx(transcriptWithSecret, { model: HAL_TINY, catalog: [HAL_TINY] });
		const rTinyLocal = await handlers.session_before_compact(bigEvent, tinyLocal.ctx);
		check(
			"an oversized input on an unchunkably small local selection is left to Pi",
			rTinyLocal === undefined && compactCalls.length === 0,
			JSON.stringify({ r: rTinyLocal, calls: compactCalls.length }),
		);

		// A split-turn preparation: the prefix is chronologically after the history,
		// so it folds into the chunk stream (last chunk) and no chunk is ever sent as
		// a prefix. The cost is that pi's "Turn Context (split turn)" marker is lost;
		// the content is kept.
		const splitPrep = { ...bigPrep(), isSplitTurn: true, turnPrefixMessages: [{ role: "user", content: "prefix:" + "p".repeat(100_000) }] };
		chunkPreps.length = 0;
		compactWith(async (preparation) => {
			chunkPreps.push(preparation);
			return { summary: `R${chunkPreps.length}`, firstKeptEntryId: preparation.firstKeptEntryId, tokensBefore: preparation.tokensBefore };
		});
		const splitCtx = mkCtx(transcriptWithSecret, { model: SUM_REMOTE });
		await handlers.session_before_compact({ ...event, preparation: splitPrep }, splitCtx.ctx);
		check(
			"a split-turn prefix folds into the chunk stream, never sent as a prefix",
			chunkPreps.length === 2 &&
				chunkPreps.every((p) => p.turnPrefixMessages.length === 0 && p.isSplitTurn === false) &&
				chunkPreps[chunkPreps.length - 1].messagesToSummarize.some((m) => m.content.startsWith("prefix:")),
			JSON.stringify(chunkPreps.map((p) => p.messagesToSummarize.length)),
		);

		// A single message bigger than the budget cannot be split further: it becomes
		// a chunk of one and the candidate decides whether it fits.
		const hugePrep = { ...bigPrep(), messagesToSummarize: [{ role: "user", content: "h".repeat(900_000) }, { role: "user", content: "s" }] };
		chunkPreps.length = 0;
		compactWith(async (preparation) => {
			chunkPreps.push(preparation);
			return { summary: `H${chunkPreps.length}`, firstKeptEntryId: preparation.firstKeptEntryId, tokensBefore: preparation.tokensBefore };
		});
		const hugeCtx = mkCtx(transcriptWithSecret, { model: SUM_REMOTE });
		await handlers.session_before_compact({ ...event, preparation: hugePrep }, hugeCtx.ctx);
		check(
			"a single message bigger than the budget becomes a chunk of one",
			chunkPreps.length === 2 && chunkPreps[0].messagesToSummarize.length === 1 && chunkPreps[1].messagesToSummarize.length === 1,
			JSON.stringify(chunkPreps.map((p) => p.messagesToSummarize.length)),
		);

		// Operator custom instructions must reach every chunk call, not just the first.
		const seenInstructions = [];
		compactWith(async (preparation, model, apiKey, headers, customInstructions) => {
			seenInstructions.push(customInstructions);
			return { summary: `I${seenInstructions.length}`, firstKeptEntryId: preparation.firstKeptEntryId, tokensBefore: preparation.tokensBefore };
		});
		const instrCtx = mkCtx(transcriptWithSecret, { model: SUM_REMOTE });
		await handlers.session_before_compact({ ...event, preparation: bigPrep(), customInstructions: "focus on Nix" }, instrCtx.ctx);
		check(
			"custom instructions reach every chunk",
			seenInstructions.length === 2 && seenInstructions.every((c) => c === "focus on Nix"),
			JSON.stringify(seenInstructions),
		);

		// The UPDATE prompt embeds the previous chunk's summary whole; the static plan
		// reserved only 4k tokens for it. A summary bigger than that reserve must
		// re-pack the remaining messages for the reduced budget, or the next chunk
		// arrives as the 400 the chunking exists to avoid. Twelve ~25k messages plan
		// 6/6; a 200k-char (50k-token) summary shrinks the effective budget to
		// 172032+4096-50000=126128, so the remaining six re-pack to 5/1.
		const growPrep = { ...bigPrep(), messagesToSummarize: Array.from({ length: 12 }, (_, i) => ({ role: "user", content: `m${i}:` + "x".repeat(100_000) })) };
		chunkPreps.length = 0;
		compactWith(async (preparation) => {
			chunkPreps.push(preparation);
			return { summary: "g".repeat(200_000), firstKeptEntryId: preparation.firstKeptEntryId, tokensBefore: preparation.tokensBefore };
		});
		const growCtx = mkCtx(transcriptWithSecret, { model: SUM_REMOTE });
		await handlers.session_before_compact({ ...event, preparation: growPrep }, growCtx.ctx);
		check(
			"a chunk summary bigger than the summary reserve re-packs the later chunks",
			JSON.stringify(chunkPreps.map((p) => p.messagesToSummarize.length)) === JSON.stringify([6, 5, 1]),
			JSON.stringify(chunkPreps.map((p) => p.messagesToSummarize.length)),
		);

		// A clean session gets the same chunking on its local fallback -- the chunked
		// path is a sizing mechanism, not a taint mechanism. The SUMMARIZERS are not in
		// this catalog, so the local candidate is reached the ordinary way.
		chunkPreps.length = 0;
		compactWith(async (preparation) => {
			chunkPreps.push(preparation);
			return { summary: `K${chunkPreps.length}`, firstKeptEntryId: preparation.firstKeptEntryId, tokensBefore: preparation.tokensBefore };
		});
		const cleanChunked = mkCtx(transcriptClean, { model: SUM_REMOTE, catalog: [HAL] });
		const rCleanChunked = await handlers.session_before_compact(bigEvent, cleanChunked.ctx);
		check(
			"a clean session chunks across the local fallback too",
			rCleanChunked?.compaction?.summary === "K2" && compactCalls.length === 2 && cleanChunked.notes.some((n) => /chunks/.test(n.message)),
			JSON.stringify({ summary: rCleanChunked?.compaction?.summary, calls: compactCalls.length }),
		);
	} finally {
		process.env.PI_CODING_AGENT_DIR = savedPiDir;
	}
}

console.log("\nextension loads in pi's own loader");
{
	const dir = agentDirWith(["local-selfhosted"]);
	const extDir = join(dir, "extensions");
	mkdirSync(extDir, { recursive: true });
	writeFileSync(join(extDir, "noop-throw.ts"), "throw new Error('deliberate load failure');\n");
	const loaded = await discoverAndLoadExtensions([], process.cwd(), dir);
	check(
		"the loader reports a broken extension (the check is sensitive)",
		loaded.errors.length > 0,
		JSON.stringify(loaded.errors.map((e) => e.error)),
	);
}

// --- the detector's fixtures ---------------------------------------------------------
// The classifier's answer, in the shape `classify()` returns and probe P1 measured
// (2026-12-11): a bool answer is `{ type: "bool", probability }`.
const CLASSIFIER = { provider: "typesafe", id: "jev-latest", api: "typesafe-system-one", type: "classifier" };
const classifiedSecret = (probability = 0.97) => ({
	api: "typesafe-system-one",
	answers: { secret: { type: "bool", probability } },
	stopReason: "stop",
});
const classifiedClean = (probability = 0.02, served) => ({
	api: "typesafe-system-one",
	// The served model, echoed only when the caller asks for it. A provider is not required
	// to echo it, and the extension's fallback for that case is what the default models.
	...(served ? { provider: "typesafe", model: served } : {}),
	answers: { secret: { type: "bool", probability } },
	stopReason: "stop",
});

/**
 * The runner's documented `tool_result` patch semantics (extensions.md): assign each
 * field the handler returned, skip `undefined` so an omitted field keeps its value,
 * and drop `structuredContent` when `content` was replaced because it may no longer
 * match. Assertion 3 is about what the NEXT REQUEST carries, so it is asserted on the
 * merge, not on the patch.
 */
function mergeToolResult(result, patch) {
	const merged = { ...result };
	for (const [key, value] of Object.entries(patch ?? {})) {
		if (value !== undefined) merged[key] = value;
	}
	if (patch && patch.content !== undefined) delete merged.structuredContent;
	return merged;
}

/** The ledger and log entries the detector wrote, by customType. */
const entriesOf = (h, customType) => h.appended().filter((e) => e.customType === customType);
const lastScan = (h) => entriesOf(h, "secret-routing.scan").at(-1);
const lastAdjudication = (h) => entriesOf(h, "secret-routing.adjudicate").at(-1);

/** A detector-loaded harness: the guard, the detector, and a models.json with the key. */
const detectorHarness = (model = LOCAL, providers = ["local-selfhosted", "typesafe"]) =>
	harness(agentDirWith(providers), model, { detector: true });

// One hit, one window, and a marker whose absence from the outgoing request is the
// whole point of assertions 3 and 15. The hit is a PUBLIC key: the prefilter flags
// `ssh-rsa AAAA` on purpose because it cannot tell a public key from a private one, and
// the classifier is the stage that can -- so the fixture exercises a real signal while
// carrying no credential. (A private-key header would say the same thing and trip the
// repository's own secret scanner, which is not a rule to work around.)
const SECRET_TEXT = ["ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQ", "marker: SUPERSECRETMARKER"].join("\n");
const textBlock = (text) => [{ type: "text", text }];

console.log("\ndetector: benign shell references and classifier identity");
{
	const benign = detectorHarness(REMOTE);
	await benign.start("startup");
	benign.setClassifier(CLASSIFIER, classifiedSecret());
	const benignInputs = [
		'token="stub-token"',
		"token=\"$(curl -fsS \"https://ghcr.io/token?scope=repository:''${repo_path}:pull\" | jq -r .token)\"",
		'token=`printf stub-token`',
		"Authorization: Bearer $token",
		"Authorization: Bearer ${token}",
		"token=$token " + String.fromCharCode(92, 10) + "  --continue",
		'curl -H "Authorization: Bearer $token" https://api.example.com/v1',
	];
	for (const text of benignInputs) {
		await benign.result("read", textBlock(text));
	}
	check(
		"non-literal shell references and the known stub do not reach the classifier",
		benign.classifierCalls().length === 0 && entriesOf(benign, "secret-routing.taint").length === 0,
		JSON.stringify({ calls: benign.classifierCalls().length, taint: entriesOf(benign, "secret-routing.taint") }),
	);
	{
		const scan = lastScan(benign).data;
		check(
			"filtered references are counted in the scan log without logging content",
			scan.hit === null &&
				scan.hits === 0 &&
				scan.benignFiltered === 2 &&
				scan.benignSignals.includes("authorization-header") &&
				scan.benignSignals.includes("bearer-token"),
			JSON.stringify(scan),
		);
	}
	{
		const h = detectorHarness(REMOTE);
		await h.start("startup");
		h.setClassifier(CLASSIFIER, classifiedClean());
		await h.result("read", textBlock("token=$token" + String.fromCharCode(92) + "literalSuffix"));
		check(
			"a backslash does not end a shell reference; literal text after it still reaches the classifier",
			h.classifierCalls().length === 1,
			JSON.stringify({ calls: h.classifierCalls().length }),
		);
	}

	const literal = detectorHarness(REMOTE);
	await literal.start("startup");
	literal.setClassifier(CLASSIFIER, classifiedClean());
	await literal.result("read", textBlock('token="abcdefghijklmnopqrstuvwxyz123456"'));
	await literal.result("read", textBlock("Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456"));
	await literal.result("read", textBlock('Authorization: Bearer $token\ntoken="abcdefghijklmnopqrstuvwxyz123456"'));
	await literal.result(
		"read",
		textBlock("token=$token aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\nAuthorization: Bearer $token bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"),
	);
	check(
		"literal credential-shaped assignments still reach the classifier, including beside a shell reference",
		literal.classifierCalls().length === 4,
		JSON.stringify({ calls: literal.classifierCalls().length }),
	);

	const identified = detectorHarness(REMOTE);
	await identified.start("startup");
	identified.setClassifier({ ...CLASSIFIER, baseUrl: "http://u:p@jev.test/v1?format=json" }, classifiedClean(0.02, "jev-latest"));
	await identified.result("read", textBlock(SECRET_TEXT));
	const adjudicated = lastAdjudication(identified).data;
	check(
		"the ledger names the requested classifier and its route",
		adjudicated.classifierRequested === "typesafe/jev-latest" &&
			adjudicated.classifierProvider === "typesafe" &&
			adjudicated.classifierModel === "jev-latest" &&
			adjudicated.classifierBaseUrl === "http://jev.test/v1" &&
			adjudicated.classifierServed === "typesafe/jev-latest",
		JSON.stringify(adjudicated),
	);
	await identified.input();
	await identified.result("read", textBlock(SECRET_TEXT));
	const cached = lastAdjudication(identified).data;
	check(
		"a cached adjudication retains the requested and served identity",
		cached.cached === true && cached.classifierRequested === "typesafe/jev-latest" && cached.classifierServed === "typesafe/jev-latest",
		JSON.stringify(cached),
	);
}

console.log("\ndetector: load-time gate and the scan log");
{
	// The enable signal is `providers.typesafe` in models.json -- the same file the
	// guard reads -- so a host with no `providers.typesafe` entry loads this file and
	// registers nothing.
	const off = harness(agentDirWith(["local-selfhosted"]), LOCAL, { detector: true });
	// `tool_result` and `input` are the detector's alone; the guard registers neither, so
	// their absence is what proves the unopted host got no detector. Asserting on the
	// whole handler list would pass on the guard's own registrations alone.
	check(
		"no providers.typesafe => the detector registers no tool_result",
		!off.registered().includes("tool_result") && !off.registered().includes("input"),
		JSON.stringify(off.registered()),
	);

	const on = detectorHarness();
	check(
		"providers.typesafe => it registers the scan and the turn boundary",
		on.registered().includes("tool_result") && on.registered().includes("input"),
		JSON.stringify(on.registered()),
	);
	await on.start("startup");
	check(
		"and announces itself once, so a detector that failed to load looks different",
		on.notes.filter((n) => /detector loaded/.test(n.message)).length === 1,
		JSON.stringify(on.notes),
	);

	check(
		"a clean result is still scanned and logged",
		(await on.result("bash", textBlock("ok"))) === undefined && entriesOf(on, "secret-routing.scan").length === 1,
		JSON.stringify(on.appended()),
	);
	check(
		"with no hit and no veto",
		lastScan(on).data.hit === null && lastScan(on).data.veto === null,
		JSON.stringify(lastScan(on).data),
	);

	await on.result("read", textBlock('api_key = "sk-live-123"'));
	check("an api-key assignment is a hit", lastScan(on).data.hit === "api-key", JSON.stringify(lastScan(on).data));

	await on.result("read", textBlock("secrets.yaml: ENC[AES256_GCM,data:abc,iv:def]"));
	check(
		"sops ciphertext is vetoed rather than hit",
		lastScan(on).data.hit === null && lastScan(on).data.veto === "sops-ciphertext",
		JSON.stringify(lastScan(on).data),
	);

	// Assertion 32. A veto returns before the hits are evaluated, so if it logs zero the scan
	// entry reads "no evidence of a problem" at every true rate and the trade the veto set makes
	// -- disclosure of secret-shaped content -- is unmeasurable. Count and signal names only.
	const vetoCalls = on.classifierCalls().length;
	await on.result("read", textBlock("secrets.yaml: ENC[AES256_GCM,data:abc,iv:def]\n# the api_key field lives in this file"));
	{
		const d = lastScan(on).data;
		check(
			"a veto records the hits it suppressed",
			d.veto === "sops-ciphertext" && d.hits === 0 && d.suppressed === 1 && d.suppressedSignals.includes("api-key"),
			JSON.stringify(d),
		);
		check("and still costs no adjudication", on.classifierCalls().length === vetoCalls, `calls=${on.classifierCalls().length}`);
	}
	await on.result("read", textBlock("nothing to see"));
	check(
		"a clean result suppresses nothing",
		lastScan(on).data.suppressed === 0 && lastScan(on).data.suppressedSignals.length === 0,
		JSON.stringify(lastScan(on).data),
	);

	await on.result("read", [{ type: "image", data: "AAAA", mimeType: "image/png" }]);
	check(
		"an image block is not scanned at all",
		lastScan(on).data.bytes === 0 && lastScan(on).data.hit === null,
		JSON.stringify(lastScan(on).data),
	);

	const before = entriesOf(on, "secret-routing.scan").length;
	await on.result("ls", textBlock("api_key = x"));
	check(
		"a tool outside the gated set is not scanned",
		entriesOf(on, "secret-routing.scan").length === before,
		`${before} -> ${entriesOf(on, "secret-routing.scan").length}`,
	);
}

console.log("\ndetector: path-shaped output is not an entropy hit");
{
	// The old entropy run included `/`, so an ordinary find listing became one
	// high-entropy run per line. Keep every path component below the run length:
	// the false positive comes from joining components, not from a secret component.
	const paths = Array.from(
		{ length: 19 },
		(_, i) => `/tmp/pi-github-repos/runtime-ojB8HR/packages/core/source/file${i}`,
	).join("\n");
	const h = detectorHarness(REMOTE);
	await h.start("startup", [{ message: { role: "assistant", content: [] } }]);
	h.setClassifier(CLASSIFIER, classifiedSecret());
	const patch = await h.result("read", textBlock(paths));
	check(
		"long filesystem paths produce no entropy hits",
		lastScan(h).data.hit === null && lastScan(h).data.hits === 0,
		JSON.stringify(lastScan(h)),
	);
	check(
		"path-only output is left intact and does not taint the session",
		patch === undefined && !sessionTaint(h.ctx).tainted && entriesOf(h, "secret-routing.taint").length === 0,
		JSON.stringify({ patch, taint: sessionTaint(h.ctx) }),
	);
	check(
		"path-only output does not cause an adjudication",
		h.classifierCalls().length === 0 && entriesOf(h, "secret-routing.adjudicate").length === 0,
		JSON.stringify({ calls: h.classifierCalls().length, adjudications: entriesOf(h, "secret-routing.adjudicate") }),
	);

	// Nix store paths contain a content-addressed hash, not a credential. Mask only
	// that hash for the entropy pass; the original text and all other signals remain.
	const nixStore = "/nix/store/0123456789abcdfghijklmnpqrsvwxyz-example-package";
	const nix = detectorHarness(REMOTE);
	await nix.start("startup", [{ message: { role: "assistant", content: [] } }]);
	nix.setClassifier(CLASSIFIER, classifiedClean());
	const nixPatch = await nix.result("bash", textBlock(nixStore));
	check(
		"a Nix store hash does not create an entropy hit",
		lastScan(nix).data.hit === null && lastScan(nix).data.hits === 0,
		JSON.stringify(lastScan(nix)),
	);
	check(
		"Nix store output is left intact without adjudication or taint",
		nixPatch === undefined && nix.classifierCalls().length === 0 && !sessionTaint(nix.ctx).tainted,
		JSON.stringify({ patch: nixPatch, calls: nix.classifierCalls().length, taint: sessionTaint(nix.ctx) }),
	);

	// Masking the hash must not mask the rest of the result: a credential-shaped
	// signal beside the path still reaches the classifier.
	const mixed = detectorHarness(REMOTE);
	await mixed.start("startup", [{ message: { role: "assistant", content: [] } }]);
	mixed.setClassifier(CLASSIFIER, classifiedClean());
	const mixedPatch = await mixed.result("bash", textBlock(`${nixStore}\napi_key = "sk-test"`));
	check(
		"a Nix store path does not hide a credential signal beside it",
		lastScan(mixed).data.hit === "api-key" && mixed.classifierCalls().length === 1 && mixedPatch === undefined,
		JSON.stringify({ scan: lastScan(mixed), calls: mixed.classifierCalls().length, patch: mixedPatch }),
	);

	// Masking the hash must not dilate an entropy-only token sharing the path
	// component: zeros would pull its run below the threshold.
	const sameComponent = detectorHarness(REMOTE);
	await sameComponent.start("startup", [{ message: { role: "assistant", content: [] } }]);
	sameComponent.setClassifier(CLASSIFIER, classifiedClean());
	const sameComponentPatch = await sameComponent.result(
		"bash",
		textBlock("/nix/store/0123456789abcdfghijklmnpqrsvwxyz-aB3dF6hJ9kL2mN5pQ8rS1tU4vW7xY0z9"),
	);
	check(
		"an entropy-only token in a Nix store path component still adjudicates",
		lastScan(sameComponent).data.hit === "high-entropy" && sameComponent.classifierCalls().length === 1 && sameComponentPatch === undefined,
		JSON.stringify({ scan: lastScan(sameComponent), calls: sameComponent.classifierCalls().length, patch: sameComponentPatch }),
	);

	// Do not fix the false positive by disabling entropy detection: a run without
	// path separators still has to reach the classifier.
	const control = detectorHarness(REMOTE);
	await control.start("startup", [{ message: { role: "assistant", content: [] } }]);
	control.setClassifier(CLASSIFIER, classifiedClean());
	const controlPatch = await control.result("read", textBlock("aB3dF6hJ9kL2mN5pQ8rS1tU4vW7xY0z9"));
	check(
		"a non-path high-entropy run still triggers adjudication",
		lastScan(control).data.hit === "high-entropy" && control.classifierCalls().length === 1 && controlPatch === undefined,
		JSON.stringify({ scan: lastScan(control), calls: control.classifierCalls().length, patch: controlPatch }),
	);

	// Nor by dropping `/` from the alphabet: it is a standard-base64 character too.
	// A 32-byte value whose slash splits the run into parts under 32 chars still
	// has to reach the classifier.
	const b64 = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 53 + 17) % 256)).toString("base64");
	const slash = detectorHarness(REMOTE);
	await slash.start("startup", [{ message: { role: "assistant", content: [] } }]);
	slash.setClassifier(CLASSIFIER, classifiedClean());
	const slashPatch = await slash.result("read", textBlock(b64));
	check(
		"a base64 run containing a slash still triggers adjudication",
		b64.includes("/") && lastScan(slash).data.hit === "high-entropy" && slash.classifierCalls().length === 1 && slashPatch === undefined,
		JSON.stringify({ b64, scan: lastScan(slash), calls: slash.classifierCalls().length, patch: slashPatch }),
	);
}

console.log("\ndetector: a classifier that cannot answer (assertion 1)");
{
	// 2026-12-02 behaviour: the content passes, nothing is tainted, and the operator is
	// told once -- a ten-result sweep must not produce ten notices.
	const h = detectorHarness(REMOTE);
	await h.start("startup", [{ message: { role: "assistant", content: [] } }]);
	h.setClassifier(CLASSIFIER, { api: "typesafe-system-one", answers: {}, stopReason: "error", errorMessage: "stub: 503" });

	const patches = [];
	for (const text of ['api_key = "a1"', 'api_key = "a2"', 'api_key = "a3"']) patches.push(await h.result("read", textBlock(text)));
	check("a dead classifier passes every result", patches.every((p) => p === undefined), JSON.stringify(patches));
	check("and taints nothing", entriesOf(h, "secret-routing.taint").length === 0 && !sessionTaint(h.ctx).tainted);
	check(
		"the operator is told once, not once per result",
		h.notes.filter((n) => /did not answer/.test(n.message)).length === 1,
		JSON.stringify(h.notes),
	);
	check(
		"and the log records why, per call",
		entriesOf(h, "secret-routing.adjudicate").length === 3 &&
			entriesOf(h, "secret-routing.adjudicate").every((e) => e.data.verdict === "unavailable" && e.data.why === "error"),
		JSON.stringify(entriesOf(h, "secret-routing.adjudicate")),
	);

	// The other half of the same guard: a non-"stop" reason with a *missing* answer.
	// `classify(undefined)` throws, and so does dereferencing a missing answer, so both
	// are guarded before anything reads `.probability`.
	const missing = detectorHarness(REMOTE);
	await missing.start("startup");
	missing.setClassifier(CLASSIFIER, { api: "typesafe-system-one", answers: {}, stopReason: "stop" });
	check("a stop with no answer is unavailable, not a crash", (await missing.result("read", textBlock(SECRET_TEXT))) === undefined);
	check("and never taints", entriesOf(missing, "secret-routing.taint").length === 0);
}

console.log("\ndetector: the §2b gate fields — adjudicateMs, queueMs, withheld, cause");
{
	// §2b's three rate gates are unfalsifiable without these. Prefilter `ms` is sub-millisecond,
	// so a latency gate read off it passes vacuously while the WAN round trip and the queue wait
	// go unrecorded; and a timeout, a 5xx, an unresolvable model and a wrong-shaped answer all
	// used to collapse into one `unavailable`.
	const timed = detectorHarness(REMOTE);
	await timed.start("startup");
	timed.setClassifier(CLASSIFIER, classifiedClean());
	await timed.result("read", textBlock(SECRET_TEXT));
	{
		const d = lastAdjudication(timed).data;
		check(
			"an adjudication records its own time and its queue wait",
			typeof d.adjudicateMs === "number" && typeof d.queueMs === "number",
			JSON.stringify(d),
		);
	}
	await timed.input();
	await timed.result("read", textBlock(SECRET_TEXT));
	check(
		"a cached verdict records neither, because it made no call",
		lastAdjudication(timed).data.cached === true && lastAdjudication(timed).data.adjudicateMs === undefined,
		JSON.stringify(lastAdjudication(timed).data),
	);

	const causeOf = async (result) => {
		const h = detectorHarness(REMOTE);
		await h.start("startup");
		h.setClassifier(CLASSIFIER, result);
		await h.result("read", textBlock(SECRET_TEXT));
		return lastAdjudication(h).data.cause;
	};
	check(
		"an abort is a timeout, the one deadline this call sets",
		(await causeOf({ api: "typesafe-system-one", answers: {}, stopReason: "aborted" })) === "timeout",
	);
	check(
		"an error whose message says so is a timeout",
		(await causeOf({ api: "typesafe-system-one", answers: {}, stopReason: "error", errorMessage: "request timed out" })) === "timeout",
	);
	check(
		"a 5xx is an error, not a timeout",
		(await causeOf({ api: "typesafe-system-one", answers: {}, stopReason: "error", errorMessage: "stub: 503" })) === "error",
	);
	check(
		"a stop with the wrong answer shape is neither",
		(await causeOf({ api: "typesafe-system-one", answers: {}, stopReason: "stop" })) === "shape",
	);
	{
		const h = detectorHarness(REMOTE);
		await h.start("startup");
		h.setClassifier(CLASSIFIER, { api: "typesafe-system-one", answers: {}, stopReason: "error", errorMessage: "stub: 503" });
		await h.result("read", textBlock(SECRET_TEXT));
		const d = lastAdjudication(h).data;
		check(
			"an unavailable result with no served model records null classifierServed",
			d.verdict === "unavailable" && d.classifierServed === null && d.classifierRequested === "typesafe/jev-latest",
			JSON.stringify(d),
		);
	}
	{
		const h = detectorHarness(REMOTE);
		await h.start("startup");
		h.setClassifier(undefined, classifiedClean());
		await h.result("read", textBlock(SECRET_TEXT));
		check(
			"an unresolvable classifier is its own cause",
			lastAdjudication(h).data.cause === "no-model",
			JSON.stringify(lastAdjudication(h).data),
		);
	}

	// A withhold has to be findable in the log and attributable to the provider it protected.
	// It is no longer criterion 1's denominator -- that is `verdict: "secret"`, because `withheld`
	// is absent on every local dispatch -- but it is still reported, and still the only record of
	// a result that actually changed the transcript.
	const w = detectorHarness(REMOTE);
	// An assistant message naming the remote model, so `dispatchedProvider` resolves rather than
	// returning unknown -- the field under test is which provider the entry names.
	await w.start("startup", [{ message: { role: "assistant", content: [], provider: REMOTE.provider, model: REMOTE.id } }]);
	w.setClassifier(CLASSIFIER, classifiedSecret());
	await w.result("read", textBlock(SECRET_TEXT));
	{
		const d = lastAdjudication(w).data;
		check(
			"a withheld result is marked withheld, with the provider it was withheld from",
			d.withheld === true && d.provider === REMOTE.provider,
			JSON.stringify(d),
		);
	}
	await w.input();
	w.setClassifier(CLASSIFIER, classifiedClean());
	await w.result("read", textBlock(["ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQ", "marker: SUPERSECRETMARKER-CLEAN"].join("\n")));
	check(
		"a clean verdict is not marked withheld",
		lastAdjudication(w).data.withheld === undefined && lastAdjudication(w).data.provider === REMOTE.provider,
		JSON.stringify(lastAdjudication(w).data),
	);
}

console.log("\ndetector: the dispatched provider is the later of model_change and the answer (assertions 8, 25, 26)");
{
	// Decision 5. A `/model` switch appends a `model_change` and sends no message, so the
	// last assistant message names the provider the session has already left. Judging a
	// gated read on that stale message is the bypass this rule closes: the read is called
	// local, passes, taints after the content is in context, and ships on the next request.
	const switchedThenRead = [
		{ message: { role: "user", content: "read the key" } },
		{ message: { role: "assistant", provider: "local-selfhosted", model: "model-a", content: [] } },
		{ type: "model_change", provider: "remote-hosted", modelId: "model-b" },
	];
	const h = detectorHarness(LOCAL);
	await h.start("startup", switchedThenRead);
	h.setClassifier(CLASSIFIER, classifiedSecret());
	const patch = await h.result("read", textBlock(SECRET_TEXT));
	check(
		"a switch to remote after the last answer makes the next gated read a remote one",
		Array.isArray(patch?.content) && !JSON.stringify(patch).includes("SUPERSECRETMARKER"),
		JSON.stringify(patch),
	);
	check(
		"and the taint records the remote provider it was withheld from",
		entriesOf(h, "secret-routing.taint").length === 1 && entriesOf(h, "secret-routing.taint")[0].data.from?.provider === "remote-hosted",
		JSON.stringify(entriesOf(h, "secret-routing.taint")),
	);

	// The mirror, so the rule cannot be inverted into "the switch always wins": an answer
	// after the switch is what actually ran. The harness model is REMOTE on purpose -- if
	// the gate read `ctx.model` instead of the branch, this would withhold and fail here.
	const answeredAfterSwitch = [
		{ type: "model_change", provider: "remote-hosted", modelId: "model-b" },
		{ message: { role: "assistant", provider: "local-selfhosted", model: "model-a", content: [] } },
	];
	const local = detectorHarness(REMOTE);
	await local.start("startup", answeredAfterSwitch);
	local.setClassifier(CLASSIFIER, classifiedSecret());
	const answered = await local.result("read", textBlock(SECRET_TEXT));
	check(
		"an answer after the switch wins, so the read is local and passes",
		answered === undefined,
		JSON.stringify(answered),
	);

	// Assertion 8 at the helper itself, including the router case: selecting `route/auto`
	// selects no physical model, and falling back to the older answer would call the
	// session local while the router may dispatch remote.
	const branchCtx = (entries) => ({
		cwd: "/home/operator/project",
		model: LOCAL,
		sessionManager: { getBranch: () => entries, getEntries: () => entries, getLeafId: () => null },
	});
	check(
		"with neither an answer nor a switch it is unknown",
		guardModule.dispatchedProvider(branchCtx([{ message: { role: "user", content: "hi" } }])) === undefined,
	);
	check(
		"a switch with no answer after it resolves to the selected provider",
		guardModule.dispatchedProvider(branchCtx([{ type: "model_change", provider: "remote-hosted", modelId: "model-b" }]))?.provider ===
			"remote-hosted",
	);
	check(
		"a switch to the router resolves to unknown, not to the older answer",
		guardModule.dispatchedProvider(
			branchCtx([
				{ message: { role: "assistant", provider: "local-selfhosted", model: "model-a", content: [] } },
				{ type: "model_change", provider: "route", modelId: "auto" },
			]),
		) === undefined,
	);
}

console.log("\ndetector: a secret verdict on a local dispatch (assertion 2)");
{
	const h = detectorHarness(LOCAL);
	await h.start("startup", [{ message: { role: "assistant", content: [] } }]);
	h.setClassifier(CLASSIFIER, classifiedSecret());

	const patch = await h.result("read", textBlock(SECRET_TEXT));

	check("the content is left intact", patch === undefined, JSON.stringify(patch));
	check("the session is tainted", sessionTaint(h.ctx).tainted, JSON.stringify(sessionTaint(h.ctx)));
	check(
		"and the ledger carries the reason and the dispatched model",
		entriesOf(h, "secret-routing.taint").length === 1 &&
			/ssh-public-key/.test(entriesOf(h, "secret-routing.taint")[0].data.reason) &&
			entriesOf(h, "secret-routing.taint")[0].data.from?.provider === "local-selfhosted" &&
			entriesOf(h, "secret-routing.taint")[0].data.from?.id === "model-a",
		JSON.stringify(entriesOf(h, "secret-routing.taint")),
	);
	check(
		"one adjudication, logged with its probability and window count",
		h.classifierCalls().length === 1 &&
			lastAdjudication(h).data.verdict === "secret" &&
			Math.abs(lastAdjudication(h).data.probability - 0.97) < 1e-9 &&
			lastAdjudication(h).data.windows === 1,
		JSON.stringify({ calls: h.classifierCalls().length, entry: lastAdjudication(h) }),
	);
	check(
		"naming the dispatch, not the operator's wish",
		h.notes.some((n) => /is local, so the secret in a read result was allowed/.test(n.message)),
		JSON.stringify(h.notes),
	);
	check(
		"the classifier is looked up by identity, not by type alone",
		JSON.stringify(h.findOfTypeCalls()) === JSON.stringify([["classifier", "typesafe", "jev-latest"]]),
		JSON.stringify(h.findOfTypeCalls()),
	);

	// Assertion 11, the half that exists without the router: a detector taint reaches the
	// guard's live reader, so a LOCAL target is still allowed and the footer says why.
	// The `route/auto` half is S8's -- phase 1 registers no router, so there is no
	// virtual model to select and nothing here could assert its dispatch.
	await h.select({ provider: "local-selfhosted", id: "model-a2" }, LOCAL);
	check("a tainted session may still move to a local model", h.setModelCalls.length === 0 && h.model().id === "model-a2");
	check("and the footer says the context holds secrets", statusTainted(h), h.status());
}

console.log("\ndetector: the dispatch predicate reads the model that ran, not the selected one");
{
	// The allow/withhold decision answers "what is about to receive these bytes", which is
	// the DISPATCHED model. Every other detector fixture lets the two coincide, because
	// `stamp()` writes the harness model onto each assistant message -- so a predicate
	// re-keyed to `ctx.model` would keep the whole suite green. This one separates them: the
	// branch's assistant message names a local provider while the selected model is remote.
	const localRan = [{ message: { role: "assistant", provider: "local-selfhosted", model: "model-a", content: [] } }];
	const h = detectorHarness(REMOTE);
	await h.start("startup", localRan);
	h.setClassifier(CLASSIFIER, classifiedSecret());
	const allowed = await h.result("read", textBlock(SECRET_TEXT));
	check("a local dispatch passes even when the selected model is remote", allowed === undefined, JSON.stringify(allowed));
	check("and it taints, because a local model already read it", sessionTaint(h.ctx).tainted);
	check(
		"naming the dispatched provider, not the selected one",
		h.notes.some((n) => /local-selfhosted is local, so the secret in a read result was allowed/.test(n.message)),
		JSON.stringify(h.notes.map((n) => n.message)),
	);
}
{
	// The mirror: the selected model is local but the branch's assistant message is remote,
	// so the bytes would go out. Re-keyed to `ctx.model`, this result would pass unjudged.
	const remoteRan = [{ message: { role: "assistant", provider: "remote-hosted", model: "model-b", content: [] } }];
	const h = detectorHarness(LOCAL);
	await h.start("startup", remoteRan);
	h.setClassifier(CLASSIFIER, classifiedSecret());
	const patch = await h.result("read", textBlock(SECRET_TEXT));
	check(
		"a remote dispatch is withheld even when the selected model is local",
		Array.isArray(patch?.content) && !JSON.stringify(patch).includes("SUPERSECRETMARKER"),
		JSON.stringify(patch),
	);
}

console.log("\ndetector: the withhold (assertion 3)");
{
	const h = detectorHarness(REMOTE);
	await h.start("startup", [{ message: { role: "assistant", content: [] } }]);
	h.setClassifier(CLASSIFIER, classifiedSecret());

	const event = {
		type: "tool_result",
		toolName: "read",
		toolCallId: "t9",
		input: { path: "secrets.txt" },
		content: textBlock(SECRET_TEXT),
		details: { truncation: { truncated: false } },
		structuredContent: { rows: [SECRET_TEXT] },
		isError: false,
		usage: { inputTokens: 12, outputTokens: 3 },
	};
	const patch = await h.result("read", event.content, {
		details: event.details,
		structuredContent: event.structuredContent,
		usage: event.usage,
	});

	check("the result is replaced", Array.isArray(patch?.content) && patch.content.length === 1, JSON.stringify(patch));
	check(
		"the patch carries content and nothing else",
		JSON.stringify(Object.keys(patch ?? {})) === '["content"]',
		JSON.stringify(Object.keys(patch ?? {})),
	);

	const merged = mergeToolResult(event, patch);
	check(
		"the placeholder is there and forbids a retry",
		/\[secret-routing\] result withheld/.test(merged.content[0].text) && /Do not retry it on this model/.test(merged.content[0].text),
		JSON.stringify(merged.content),
	);
	check(
		"and the original bytes are absent from what the next request carries",
		!JSON.stringify(merged).includes("SUPERSECRETMARKER") && !JSON.stringify(merged).includes("AAAAB3NzaC1yc2E"),
	);
	check(
		"isError and usage survive the omission (the runner merges field by field)",
		merged.isError === false && merged.usage?.inputTokens === 12,
		JSON.stringify({ isError: merged.isError, usage: merged.usage }),
	);
	check("structuredContent is dropped because content was replaced", !("structuredContent" in merged));
	check(
		"details is not carrying the withheld bytes",
		merged.details === undefined || !JSON.stringify(merged.details).includes("SUPERSECRETMARKER"),
		JSON.stringify(merged.details),
	);
	check("the session is tainted", sessionTaint(h.ctx).tainted && entriesOf(h, "secret-routing.taint").length === 1);
	check(
		"one call, with a deadline, no retries, and the context's abort signal",
		h.classifierCalls().length === 1 &&
			h.classifierCalls()[0].options?.timeoutMs === TIMEOUT_MS &&
			h.classifierCalls()[0].options?.maxRetries === 0 &&
			h.classifierCalls()[0].options?.signal === h.ctx.signal,
		JSON.stringify(h.classifierCalls()[0]?.options),
	);
	check(
		"and the question is one positively-phrased bool",
		h.classifierCalls()[0].context?.questions?.secret?.type === "bool" &&
			h.classifierCalls()[0].context.questions.secret.criteria?.true?.length > 0 &&
			h.classifierCalls()[0].context.questions.secret.criteria?.false?.length > 0,
		JSON.stringify(h.classifierCalls()[0].context),
	);
	check(
		"the operator is told what was withheld and how to read it",
		h.notes.some((n) => /withheld a read result from remote-hosted/.test(n.message) && /\/model/.test(n.message)),
		JSON.stringify(h.notes),
	);
}

console.log("\ndetector: operator clear releases a withheld read (issue #233)");
{
	const h = detectorHarness(REMOTE);
	await h.start("startup", [{ message: { role: "assistant", content: [] } }]);
	const sweep = Array.from({ length: 24 }, (_, i) => `password = "p${i}"`).join("\n");
	const first = await h.result("read", textBlock(sweep));
	check("the fixture is withheld before the clear", Array.isArray(first?.content), JSON.stringify(first));
	const firstId = h.lastResultEvent().toolCallId;
	await h.runCommand("secret-guard-clear");
	check("the operator clear is recorded", entriesOf(h, "secret-routing.clear").length === 1);
	const restored = { role: "toolResult", toolCallId: firstId, toolName: "read", content: textBlock(sweep), isError: false };
	check(
		"the cleared result is not re-imposed at request time",
		(await h.contextWithSystem([restored])) === undefined,
	);
	const released = await h.contextWithSystem([
		{ role: "toolResult", toolCallId: firstId, toolName: "read", content: first.content, isError: false },
	]);
	check(
		"the old placeholder becomes a retryable release notice",
		released !== undefined &&
			/released/i.test(JSON.stringify(released)) &&
			!/Do not retry/.test(JSON.stringify(released)) &&
			!/p0/.test(JSON.stringify(released)),
		JSON.stringify(released),
	);
	const withImage = {
		...restored,
		content: [...textBlock(sweep), { type: "image", data: "aW1hZ2U=", mimeType: "image/png" }],
	};
	const injected = await h.contextWithSystem([withImage]);
	check(
		"a released result does not allow a different image payload",
		injected !== undefined && !JSON.stringify(injected).includes("aW1hZ2U="),
		JSON.stringify(injected),
	);
	const second = await h.result("read", textBlock(sweep));
	check("re-reading the cleared result is allowed", second === undefined, JSON.stringify(second));
	check("the cleared read does not re-taint the session", !sessionTaint(h.ctx).tainted);
	const unrelated = Array.from({ length: 24 }, (_, i) => `password = "q${i}"`).join("\n");
	const other = await h.result("read", textBlock(unrelated));
	check("unrelated content is still withheld", Array.isArray(other?.content), JSON.stringify(other));
	check("the unrelated content taints the session", sessionTaint(h.ctx).tainted);
}

console.log("\ndetector: one clear covers every withheld result (issue #233)");
{
	const h = detectorHarness(REMOTE);
	await h.start("startup", [{ message: { role: "assistant", content: [] } }]);
	const firstText = Array.from({ length: 24 }, (_, i) => `password = "a${i}"`).join("\n");
	const secondText = Array.from({ length: 24 }, (_, i) => `password = "b${i}"`).join("\n");
	const first = await h.result("read", textBlock(firstText));
	const second = await h.result("read", textBlock(secondText));
	check("both results are withheld before the clear", Array.isArray(first?.content) && Array.isArray(second?.content));
	await h.runCommand("secret-guard-clear");
	const clear = entriesOf(h, "secret-routing.clear").at(-1);
	check("the clear records both content fingerprints", clear?.data.contentHashes?.length === 2, JSON.stringify(clear?.data));
	check("both cleared results can be read again", (await h.result("read", textBlock(firstText))) === undefined && (await h.result("read", textBlock(secondText))) === undefined);
	check("the cleared results do not re-taint the session", !sessionTaint(h.ctx).tainted);
}

console.log("\ndetector: clear release ignores volatile tool details (issue #233)");
{
	const h = detectorHarness(REMOTE);
	await h.start("startup", [{ message: { role: "assistant", content: [] } }]);
	h.setClassifier(CLASSIFIER, classifiedSecret());
	const first = await h.result("bash", textBlock(SECRET_TEXT), {
		details: { fullOutputPath: "/tmp/pi-bash-first.txt" },
	});
	check("the bash result is withheld before the clear", Array.isArray(first?.content), JSON.stringify(first));
	await h.runCommand("secret-guard-clear");
	const retried = await h.result("bash", textBlock(SECRET_TEXT), {
		details: { fullOutputPath: "/tmp/pi-bash-second.txt" },
	});
	check("a cleared bash re-read with a fresh temp path is allowed", retried === undefined, JSON.stringify(retried));
	check("the re-read does not re-taint the session", !sessionTaint(h.ctx).tainted);
}

console.log("\ndetector: a cleared placeholder is rewritten after reload (issue #233)");
{
	const first = detectorHarness(REMOTE);
	await first.start("startup", [{ message: { role: "assistant", content: [] } }]);
	const sweep = Array.from({ length: 24 }, (_, i) => `token = "p${i}"`).join("\n");
	const patch = await first.result("read", textBlock(sweep));
	const id = first.lastResultEvent().toolCallId;
	await first.runCommand("secret-guard-clear");
	const placeholder = { role: "toolResult", toolCallId: id, toolName: "read", content: patch.content, isError: false };
	const second = detectorHarness(REMOTE);
	await second.start("resume", [...first.appended(), { message: placeholder }]);
	const released = await second.contextWithSystem([placeholder]);
	check(
		"the cleared placeholder is rewritten in a fresh extension instance",
		released !== undefined && /released/i.test(JSON.stringify(released)) && !/Do not retry/.test(JSON.stringify(released)),
		JSON.stringify(released),
	);
}

console.log("\ndetector: a clear releases a throw-withheld read from a tainted session (issue #233)");
{
	const h = detectorHarness(REMOTE);
	await h.start("startup", [{ message: { role: "assistant", content: [] } }]);
	h.setClassifier(CLASSIFIER, classifiedSecret());
	await h.result("read", textBlock(SECRET_TEXT));
	const findOfType = h.ctx.modelRegistry.findOfType;
	h.ctx.modelRegistry.findOfType = () => {
		throw new Error("stub: registry exploded");
	};
	const thrownText = `${SECRET_TEXT}\nsecond marker`;
	const thrown = await h.result("read", textBlock(thrownText));
	check("the already-tainted throw result is withheld", Array.isArray(thrown?.content), JSON.stringify(thrown));
	h.ctx.modelRegistry.findOfType = findOfType;
	await h.runCommand("secret-guard-clear");
	const clear = entriesOf(h, "secret-routing.clear").at(-1);
	check("the clear includes the throw-withheld fingerprint", clear?.data.contentHashes?.length === 2, JSON.stringify(clear?.data));
	const reread = await h.result("read", textBlock(thrownText));
	check("re-reading the throw-withheld content is allowed", reread === undefined, JSON.stringify(reread));
	check("and does not re-taint the session", !sessionTaint(h.ctx).tainted);
}

console.log("\ndetector: a legacy clear explains unreleased reads (issue #233)");
{
	const h = detectorHarness(REMOTE);
	await h.start("startup", [{ message: { role: "assistant", content: [] } }]);
	h.setClassifier(CLASSIFIER, classifiedSecret());
	await h.result("read", textBlock(SECRET_TEXT));
	// Model a transcript written before content fingerprints were recorded.
	for (const entry of h.appended()) {
		if (entry.customType === "secret-routing.taint" || entry.customType === "secret-routing.adjudicate") {
			delete entry.data.contentHash;
		}
	}
	await h.runCommand("secret-guard-clear");
	check(
		"the clear says that legacy withheld reads were not released",
		h.notes.some((n) => /no content fingerprints/i.test(n.message)),
		JSON.stringify(h.notes.map((n) => n.message)),
	);
}

console.log("\ndetector: a clean verdict passes and is not memoised as secret");
{
	const h = detectorHarness(REMOTE);
	await h.start("startup");
	h.setClassifier(CLASSIFIER, classifiedClean());
	check("a clean verdict passes the content", (await h.result("read", textBlock(SECRET_TEXT))) === undefined);
	check("and taints nothing", entriesOf(h, "secret-routing.taint").length === 0 && !sessionTaint(h.ctx).tainted);
	check(
		"the probability is logged so the threshold can be set from data",
		Math.abs(lastAdjudication(h).data.probability - 0.02) < 1e-9,
		JSON.stringify(lastAdjudication(h).data),
	);
}

console.log("\ndetector: hit budget and window placement (assertions 12, 12a)");
{
	// Twelve distinct hits: over MAX_WINDOWS (8). The budget branch runs BEFORE any
	// slice, so this taints instead of adjudicating the first eight and passing the rest.
	const h = detectorHarness(REMOTE);
	await h.start("startup");
	h.setClassifier(CLASSIFIER, classifiedSecret());
	const sweep = Array.from({ length: 12 }, (_, i) => `password = "p${i}"`).join("\n");

	const patch = await h.result("bash", textBlock(sweep));
	check("a sweep over the hit budget withholds on a remote dispatch", Array.isArray(patch?.content), JSON.stringify(patch));
	check("with no adjudication at all", h.classifierCalls().length === 0, JSON.stringify(h.classifierCalls()));
	check("and the session tainted", sessionTaint(h.ctx).tainted);
	check(
		"the log attributes it to the budget, with the hit count",
		lastAdjudication(h).data.verdict === "budget exceeded" && lastAdjudication(h).data.hits === 12,
		JSON.stringify(lastAdjudication(h).data),
	);
	check(
		"and the taint reason names the window budget it hit, not the turn's",
		/window budget/.test(entriesOf(h, "secret-routing.taint")[0]?.data.reason ?? ""),
		JSON.stringify(entriesOf(h, "secret-routing.taint")),
	);

	// Assertion 12a: one hit deep inside a 200 KiB result is adjudicated normally, and
	// what leaves the host is the window, not the head of the blob.
	const deep = detectorHarness(REMOTE);
	await deep.start("startup");
	deep.setClassifier(CLASSIFIER, classifiedSecret());
	const filler = "x".repeat(100 * 1024);
	const big = `${filler}\n${SECRET_TEXT}\n${filler}`;

	const deepPatch = await deep.result("read", textBlock(big));
	check("a single deep hit is adjudicated", deep.classifierCalls().length === 1);
	check("in exactly one window", lastAdjudication(deep).data.windows === 1, JSON.stringify(lastAdjudication(deep).data));
	check(
		"and the window is the hit's neighbourhood, not the head of the file",
		// 600 x's is more filler than one +/-WINDOW_BYTES window can carry, and far less
		// than the file -- so this discriminates "the window" from "the first 2 KiB".
		deep.classifierCalls()[0].context.state.text.length < 2000 &&
			deep.classifierCalls()[0].context.state.text.includes("SUPERSECRETMARKER") &&
			!/^x{600}/.test(deep.classifierCalls()[0].context.state.text),
		`payload=${deep.classifierCalls()[0].context.state.text.length}B`,
	);
	check("a secret verdict on that window withholds", Array.isArray(deepPatch?.content));
}

console.log("\ndetector: the per-turn budget and the concurrency cap (assertion 21)");
{
	// A clean classifier makes the assertion sharp: twelve results are adjudicated and
	// pass, and the eight past the cap taint without a call -- so the eight are withheld
	// on a remote dispatch even though the classifier would have cleared them. That false
	// taint is the accepted cost of decision 17's rule, applied to a turn.
	const h = detectorHarness(REMOTE);
	await h.start("startup");
	h.setClassifier(CLASSIFIER, classifiedClean());
	const results = [];
	for (let i = 0; i < 20; i++) {
		results.push(await h.result("read", textBlock(`api_key = "sk-${i}"`)));
	}
	check("exactly MAX_PER_TURN adjudications are admitted", h.classifierCalls().length === 12, `calls=${h.classifierCalls().length}`);
	check("the turn completes and no result is dropped", results.length === 20 && results.every((r) => r === undefined || Array.isArray(r.content)), JSON.stringify(results.map((r) => typeof r)));
	check(
		"the eight past the cap are withheld, not passed",
		results.slice(0, 12).every((r) => r === undefined) && results.slice(12).every((r) => Array.isArray(r?.content)),
		JSON.stringify(results.map((r) => (r ? "withheld" : "passed"))),
	);
	check(
		"and the log says which budget fired",
		entriesOf(h, "secret-routing.adjudicate").filter((e) => e.data.verdict === "turn budget exceeded").length === 8,
		JSON.stringify(entriesOf(h, "secret-routing.adjudicate").map((e) => e.data.verdict)),
	);
	check(
		"and the taint reason names the turn's budget, not the window's",
		/per-turn|turn's|adjudication budget/.test(entriesOf(h, "secret-routing.taint")[0]?.data.reason ?? "") &&
			!/window budget/.test(entriesOf(h, "secret-routing.taint")[0]?.data.reason ?? ""),
		JSON.stringify(entriesOf(h, "secret-routing.taint")),
	);

	// A new user message is a new turn: `input` resets the counter.
	await h.input();
	await h.result("read", textBlock('api_key = "sk-after-the-turn"'));
	check("the next turn gets a fresh budget", h.classifierCalls().length === 13, `calls=${h.classifierCalls().length}`);

	// A command-driven run fires no `input` at all, so the reset cannot live only there:
	// without it a `/review`-style run spends a budget the operator already spent, and every
	// hit-bearing result is withheld with no verdict behind it. The budget has to be spent
	// FIRST, or this check passes for the trivial reason that there was budget left.
	await h.input();
	let spentPatch;
	for (let i = 0; i < 20; i++) spentPatch = await h.result("read", textBlock(`AGE-SECRET-KEY-...-${i}`));
	check("the turn's budget can be spent again", Array.isArray(spentPatch?.content), JSON.stringify(spentPatch));
	const beforeAgentStart = h.classifierCalls().length;
	await h.agentStart();
	const afterAgentStart = await h.result("read", textBlock("AGE-SECRET-KEY-...-after-agent-start"));
	check(
		"a run that fired no input gets a fresh budget too",
		h.classifierCalls().length === beforeAgentStart + 1 && afterAgentStart === undefined,
		`calls=${beforeAgentStart}->${h.classifierCalls().length} patch=${JSON.stringify(afterAgentStart)}`,
	);

	// MAX_CONCURRENT bounds the burst: pi runs a turn's tool calls in parallel, so six
	// hit-bearing results must queue rather than all reach the endpoint at once.
	const burst = detectorHarness(REMOTE);
	await burst.start("startup");
	let inFlight = 0;
	let peak = 0;
	burst.setClassifier(CLASSIFIER, async () => {
		inFlight++;
		peak = Math.max(peak, inFlight);
		await new Promise((resolve) => setTimeout(resolve, 5));
		inFlight--;
		return classifiedClean();
	});
	await Promise.all(Array.from({ length: 6 }, (_, i) => burst.result("read", textBlock(`token = "t${i}"`))));
	check("at most MAX_CONCURRENT adjudications run at once", peak === 4, `peak=${peak}`);
}

console.log("\ndetector: the verdict memo is bounded");
{
	const h = detectorHarness(REMOTE);
	await h.start("startup");
	h.setClassifier(CLASSIFIER, classifiedClean());

	await h.result("read", textBlock(SECRET_TEXT));
	await h.result("read", textBlock(SECRET_TEXT));
	check("identical bytes are adjudicated once", h.classifierCalls().length === 1, `calls=${h.classifierCalls().length}`);
	check("and the reuse is logged as such", lastAdjudication(h).data.cached === true, JSON.stringify(lastAdjudication(h).data));

	// MEMO_LIMIT is 256 in the extension; 300 distinct payloads must evict the first one,
	// so re-reading it is a new call. Raising that cap means changing this number too --
	// the point of the check is that the map cannot grow without bound.
	for (let i = 0; i < 300; i++) {
		await h.input();
		await h.result("read", textBlock(`api_key = "sk-memo-${i}"`));
	}
	const before = h.classifierCalls().length;
	await h.input();
	await h.result("read", textBlock(SECRET_TEXT));
	check("an evicted verdict is adjudicated again", h.classifierCalls().length === before + 1, `${before} -> ${h.classifierCalls().length}`);
}

console.log("\ndetector: the memo key carries the classifier that answered (assertion 31)");
{
	// `jev-latest` is an alias -- P1 measured it and `jevos-v5` naming one model -- and the
	// design expects it to be repointed at a successor. A key of payload alone is unchanged by
	// that swap, so a stale 'not secret' would be served from the memo with no request and no
	// log line: the one failure mode the memo creates.
	const h = detectorHarness(REMOTE);
	await h.start("startup");
	h.setClassifier(CLASSIFIER, () => classifiedClean(0.02, "jev-latest"));
	await h.result("read", textBlock(SECRET_TEXT));
	await h.result("read", textBlock(SECRET_TEXT));
	check(
		"a stable served model still memoises",
		h.classifierCalls().length === 1 && lastAdjudication(h).data.cached === true,
		`calls=${h.classifierCalls().length}`,
	);

	// The alias now names another model. The next adjudication learns that, and everything
	// cached under the old name must go with it.
	h.setClassifier(CLASSIFIER, () => classifiedClean(0.02, "jevos-v2"));
	await h.input();
	await h.result("read", textBlock(["ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQ", "marker: SUPERSECRETMARKER-SWAPPED"].join("\n")));
	check("the swap is adjudicated, not skipped", h.classifierCalls().length === 2, `calls=${h.classifierCalls().length}`);
	await h.input();
	await h.result("read", textBlock(SECRET_TEXT));
	check(
		"and bytes cached under the old name are adjudicated again",
		h.classifierCalls().length === 3,
		`calls=${h.classifierCalls().length}`,
	);
	check("the re-adjudication is not logged as a cache hit", lastAdjudication(h).data.cached !== true, JSON.stringify(lastAdjudication(h).data));
}

console.log("\ndetector: a later handler cannot restore what was withheld (assertion 15)");
{
	const h = detectorHarness(REMOTE);
	await h.start("startup");
	h.setClassifier(CLASSIFIER, classifiedSecret());
	const patch = await h.result("read", textBlock(SECRET_TEXT));
	check("the result is withheld at tool_result first", Array.isArray(patch?.content));

	// The property, not the position. Handler order is filesystem order (an unsorted
	// directory read) and cannot be pinned, so this models the worst case: a handler
	// loaded AFTER this one returns the original content in full, which the runner's
	// field-by-field merge lets win. The re-scan then runs at request time on the list
	// the request will carry.
	const id = h.lastResultEvent().toolCallId;
	const restored = { role: "toolResult", toolCallId: id, toolName: "read", content: textBlock(SECRET_TEXT), isError: false, timestamp: 1 };
	const request = await h.contextWithSystem([{ role: "user", content: "carry on" }, restored]);
	const sent = request?.messages ?? [];
	// `sent.length` and the id are part of the predicate on purpose: with only the absence
	// of the marker, a handler that returns no request at all would pass this vacuously.
	check(
		"the restored original never reaches the outgoing request",
		sent.length === 2 &&
			sent[1]?.toolCallId === id &&
			!JSON.stringify(sent).includes("SUPERSECRETMARKER") &&
			!JSON.stringify(sent).includes("AAAAB3NzaC1yc2E"),
		JSON.stringify(sent),
	);
	check("the placeholder is what the request carries", JSON.stringify(sent).includes("[secret-routing] result withheld"));
	check(
		"and the message keeps its identity and its other fields",
		sent[1]?.toolCallId === id && sent[1]?.toolName === "read" && sent[1]?.isError === false && sent[1]?.timestamp === 1,
		JSON.stringify(sent[1]),
	);
	check("the unrelated message is passed through", JSON.stringify(sent[0]) === JSON.stringify({ role: "user", content: "carry on" }));

	// Idempotent, and it does not rewrite every request: an already-placeholder message and
	// a request with nothing withheld both come back as "no change".
	const already = { role: "toolResult", toolCallId: id, toolName: "read", content: sent[1].content, isError: false, timestamp: 1 };
	check("re-imposing on an already-withheld message is a no-op", (await h.contextWithSystem([already])) === undefined);
	check("and a request with nothing withheld is untouched", (await h.contextWithSystem([{ role: "user", content: "hello" }])) === undefined);

	// A session replacement is not a reload. `/resume` and `/fork` keep this extension
	// instance, and their transcript carries the placeholder this map owns -- so the ids must
	// survive `session_start`, or the re-scan goes blind on exactly the transcripts it is
	// there for. (A `/reload` re-runs the factory, so an empty map afterwards is by
	// construction, not a bug; the transcript still holds the placeholder.)
	await h.start("fork", []);
	const afterFork = await h.contextWithSystem([restored]);
	check(
		"the withheld ids survive a session replacement",
		afterFork !== undefined && !JSON.stringify(afterFork.messages ?? []).includes("SUPERSECRETMARKER"),
		JSON.stringify(afterFork),
	);

	// The failure path withholds too, so it has to register its id as well. A restore by a
	// later handler is the same load order the re-scan exists for, and an unregistered
	// failure-path placeholder would be the one withhold it cannot re-impose -- which is
	// exactly the invariant S5b states without exceptions. The throw is forced at
	// `findOfType`, the first thing that can fail after the prefilter hits.
	const failing = detectorHarness(REMOTE);
	await failing.start("startup");
	failing.setClassifier(CLASSIFIER, classifiedSecret());
	failing.ctx.modelRegistry.findOfType = () => {
		throw new Error("stub: the registry exploded");
	};
	const failedPatch = await failing.result("read", textBlock(SECRET_TEXT));
	check(
		"a throwing detector still withholds on a remote dispatch",
		Array.isArray(failedPatch?.content) && !JSON.stringify(failedPatch).includes("SUPERSECRETMARKER"),
		JSON.stringify(failedPatch),
	);
	check(
		"and the ledger records the failure",
		entriesOf(failing, "secret-routing.adjudicate").some((e) => e.data.verdict === "unavailable" && e.data.cause === "throw") &&
			entriesOf(failing, "secret-routing.adjudicate").length === 1 &&
			entriesOf(failing, "secret-routing.taint").length === 1,
		JSON.stringify(failing.appended().map((e) => e.customType)),
	);
	const failedId = failing.lastResultEvent().toolCallId;
	const failedRestore = { role: "toolResult", toolCallId: failedId, toolName: "read", content: textBlock(SECRET_TEXT), isError: false, timestamp: 1 };
	const failedRequest = await failing.contextWithSystem([{ role: "user", content: "carry on" }, failedRestore]);
	check(
		"and a restoring handler cannot put a failure-path withhold back in the request",
		failedRequest !== undefined && !JSON.stringify(failedRequest.messages ?? []).includes("SUPERSECRETMARKER"),
		JSON.stringify(failedRequest),
	);

	// The three statements in that catch are independent. The throw that brought us here can
	// itself be a failing `pi.appendEntry`, and the log used to run first inside one try, so a
	// log that could not be written also cost the ledger entry and the once-per-session
	// notice. Fail the log only, and assert the other two still happened.
	const unlogged = detectorHarness(REMOTE);
	await unlogged.start("startup");
	unlogged.setClassifier(CLASSIFIER, classifiedSecret());
	unlogged.ctx.modelRegistry.findOfType = () => {
		throw new Error("stub: the registry exploded");
	};
	unlogged.failAppend((customType) => customType === "secret-routing.adjudicate");
	const unloggedPatch = await unlogged.result("read", textBlock(SECRET_TEXT));
	check(
		"a log that cannot be written still leaves the withhold in place",
		Array.isArray(unloggedPatch?.content) && !JSON.stringify(unloggedPatch).includes("SUPERSECRETMARKER"),
		JSON.stringify(unloggedPatch),
	);
	check(
		"and the ledger still records the taint",
		entriesOf(unlogged, "secret-routing.taint").length === 1,
		JSON.stringify(unlogged.appended().map((e) => e.customType)),
	);
	check(
		"and the failure is still announced",
		unlogged.notes.some((n) => n.level === "error" && /failed before reaching a verdict/.test(n.message)),
		JSON.stringify(unlogged.notes.map((n) => n.message)),
	);

	// The local dispatch is the case the ledger decides. A local read taints because the
	// model already saw it -- but only if the taint can be recorded. When it cannot, the
	// live fold reports clean (a readable branch, no entry), so passing would leave material
	// in the context that nothing gates and a later switch to remote would be allowed. That
	// is why this withholds even though the dispatch is local, the same fail-closed direction
	// the guard takes when its own append throws.
	const unrecorded = detectorHarness(LOCAL);
	// The assistant message is what makes this dispatch local: `dispatchedProvider` reads it,
	// and without one the gate fails closed on its own and the check would prove nothing.
	await unrecorded.start("startup", [{ message: { role: "assistant", content: [] } }]);
	unrecorded.setClassifier(CLASSIFIER, classifiedSecret());
	unrecorded.ctx.modelRegistry.findOfType = () => {
		throw new Error("stub: the registry exploded");
	};
	unrecorded.failAppend((customType) => customType === "secret-routing.taint");
	const unrecordedPatch = await unrecorded.result("read", textBlock(SECRET_TEXT));
	check(
		"a local dispatch whose taint cannot be recorded is withheld, not passed",
		Array.isArray(unrecordedPatch?.content) && !JSON.stringify(unrecordedPatch).includes("SUPERSECRETMARKER"),
		JSON.stringify(unrecordedPatch),
	);
	check(
		"and it says the taint could not be recorded",
		unrecorded.notes.some((n) => n.level === "error" && /could not be recorded/.test(n.message)),
		JSON.stringify(unrecorded.notes.map((n) => n.message)),
	);
	check(
		"and nothing was recorded to contradict that",
		entriesOf(unrecorded, "secret-routing.taint").length === 0,
		JSON.stringify(unrecorded.appended().map((e) => e.customType)),
	);
	check(
		"and the entry for that withheld local read says it was withheld",
		entriesOf(unrecorded, "secret-routing.adjudicate").length === 1 &&
			entriesOf(unrecorded, "secret-routing.adjudicate")[0].data.withheld === true,
		JSON.stringify(entriesOf(unrecorded, "secret-routing.adjudicate").map((e) => e.data)),
	);

	// The mirror: the same failure on a local dispatch whose taint WAS recorded still lets
	// the content through, because a local model has already read it and the guard now knows.
	const recordedLocal = detectorHarness(LOCAL);
	await recordedLocal.start("startup", [{ message: { role: "assistant", content: [] } }]);
	recordedLocal.setClassifier(CLASSIFIER, classifiedSecret());
	recordedLocal.ctx.modelRegistry.findOfType = () => {
		throw new Error("stub: the registry exploded");
	};
	const recordedLocalPatch = await recordedLocal.result("read", textBlock(SECRET_TEXT));
	check("a local dispatch that records its taint still passes", recordedLocalPatch === undefined, JSON.stringify(recordedLocalPatch));
	check(
		"because the ledger holds the taint",
		entriesOf(recordedLocal, "secret-routing.taint").length === 1,
		JSON.stringify(recordedLocal.appended().map((e) => e.customType)),
	);

	// A result that was NOT withheld is not rewritten, which is what keeps the hook from
	// touching every request in a clean session.
	const clean = detectorHarness(REMOTE);
	await clean.start("startup");
	clean.setClassifier(CLASSIFIER, classifiedClean());
	await clean.result("read", textBlock(SECRET_TEXT));
	const cleanId = clean.lastResultEvent().toolCallId;
	const untouched = await clean.contextWithSystem([
		{ role: "toolResult", toolCallId: cleanId, toolName: "read", content: textBlock(SECRET_TEXT), isError: false, timestamp: 1 },
	]);
	check("a clean verdict leaves the transcript alone", untouched === undefined);
}

console.log("\ndetector: assertions 3 and 15 with the full package set loaded (S6's gate)");
{
	// Not the harness. This loads the three extensions through pi's own loader in the store
	// layout, so the assertions run against the real module graph: the cross-import resolves,
	// the opt-in is read from models.json by the real `agentDir()`, and no other extension's
	// `tool_result` or `context_with_system` handler is in the way. What the harness cannot
	// show is that the behaviour survives being loaded by pi rather than by a stub.
	const storeDir = mkdtempSync(join(tmpdir(), "pi-ext-full-"));
	const dir = agentDirWith(["local-selfhosted", "typesafe"]);
	const extDir = join(dir, "extensions");
	mkdirSync(extDir, { recursive: true });
	for (const [source, name] of [
		[GUARD, "sops-routing-guard.ts"],
		[COMPACTION, "compaction-summarizer.ts"],
		[SECRET_ROUTING, "secret-routing.ts"],
	]) {
		copyFileSync(source, join(storeDir, name));
		symlinkSync(join(storeDir, name), join(extDir, name));
	}
	const savedPiDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	try {
		const loaded = await discoverAndLoadExtensions([], process.cwd(), dir);
		check("the full package set loads with zero errors", loaded.errors.length === 0, JSON.stringify(loaded.errors.map((e) => e.error)));

		// The loader's runtime is the application's to initialise; stand in for it so
		// `pi.appendEntry` reaches a recorder instead of throwing "not initialized".
		const appended = [];
		loaded.runtime.appendEntry = (customType, data) => {
			appended.push({ customType, data });
			return "entry";
		};

		const detectorExt = loaded.extensions.find((e) => e.path.endsWith("secret-routing.ts"));
		check(
			"the detector registered both hooks under the real loader",
			detectorExt?.handlers.get("tool_result")?.length === 1 && detectorExt?.handlers.get("context_with_system")?.length === 1,
			JSON.stringify(loaded.extensions.map((e) => e.path)),
		);

		// A ctx with the members the detector reads. The classifier is a stub: the suite never
		// puts a request on the wire, and that is structural, not a convention.
		const calls = [];
		const ctx = {
			cwd: process.cwd(),
			model: REMOTE,
			signal: new AbortController().signal,
			sessionManager: { getBranch: () => [], getEntries: () => [], getLeafId: () => null },
			modelRegistry: {
				getAll: () => [],
				findOfType: () => CLASSIFIER,
				classify: async () => {
					calls.push(1);
					return classifiedSecret();
				},
			},
			ui: { notify: () => {}, setStatus: () => {} },
		};
		const [onToolResult] = detectorExt.handlers.get("tool_result");
		const [onRequest] = detectorExt.handlers.get("context_with_system");

		const patch = await onToolResult(
			{ type: "tool_result", toolName: "read", toolCallId: "rt1", input: {}, content: textBlock(SECRET_TEXT), isError: false },
			ctx,
		);
		check(
			"assertion 3 under the loaded set: the result is withheld",
			Array.isArray(patch?.content) && !JSON.stringify(patch).includes("SUPERSECRETMARKER"),
			JSON.stringify(patch),
		);
		check(
			"and it came from an adjudication, not from the failure path",
			calls.length === 1 && appended.some((e) => e.customType === "secret-routing.taint"),
			JSON.stringify(appended.map((e) => e.customType)),
		);

		// A second `tool_result` handler restores the original text and wins the merge.
		const restored = { role: "toolResult", toolCallId: "rt1", toolName: "read", content: textBlock(SECRET_TEXT), isError: false, timestamp: 1 };
		const outgoing = await onRequest({ type: "context_with_system", messages: [{ role: "user", content: "carry on" }, restored] }, ctx);
		check(
			"assertion 15 under the loaded set: the restored text is re-withheld",
			outgoing !== undefined &&
				!JSON.stringify(outgoing.messages).includes("SUPERSECRETMARKER") &&
				JSON.stringify(outgoing.messages).includes("result withheld"),
			JSON.stringify(outgoing),
		);
	} finally {
		process.env.PI_CODING_AGENT_DIR = savedPiDir;
	}
}

console.log("\nboth extensions load together (the cross-import resolves under pi's loader)");
{
	// The layout has to be the one home-manager produces, not merely a directory
	// holding both files. pi realpaths each extension before importing it
	// (canonicalizePath in dist/utils/paths.js), so what matters is where the
	// REAL file lives: home-manager installs both from ONE store directory
	// (piExtensionStoreDir), and the agent dir holds symlinks to it. Copying the
	// two files side by side would pass with the old one-file-per-store-path
	// install too, and that is exactly the case that fails in production.
	const storeDir = mkdtempSync(join(tmpdir(), "pi-extensions-store-"));
	const dir = agentDirWith(["local-selfhosted"]);
	const extDir = join(dir, "extensions");
	mkdirSync(extDir, { recursive: true });
	copyFileSync(GUARD, join(storeDir, "sops-routing-guard.ts"));
	copyFileSync(COMPACTION, join(storeDir, "compaction-summarizer.ts"));
	copyFileSync(SECRET_ROUTING, join(storeDir, "secret-routing.ts"));
	symlinkSync(join(storeDir, "sops-routing-guard.ts"), join(extDir, "sops-routing-guard.ts"));
	symlinkSync(join(storeDir, "compaction-summarizer.ts"), join(extDir, "compaction-summarizer.ts"));
	symlinkSync(join(storeDir, "secret-routing.ts"), join(extDir, "secret-routing.ts"));
	const loaded = await discoverAndLoadExtensions([], process.cwd(), dir);
	check(
		"guard + summarizer + detector load with zero errors from the store layout",
		loaded.errors.length === 0,
		JSON.stringify(loaded.errors.map((e) => e.error)),
	);
}
{
	// The negative control: one directory per file, which is what a per-file
	// `source` gave each extension before piExtensionStoreDir. If this ever passes,
	// pi stopped canonicalizing extension paths and the shared store directory is no
	// longer load-bearing -- worth knowing before anyone undoes it.
	const a = mkdtempSync(join(tmpdir(), "store-a-"));
	const b = mkdtempSync(join(tmpdir(), "store-b-"));
	const dir = agentDirWith(["local-selfhosted"]);
	const extDir = join(dir, "extensions");
	mkdirSync(extDir, { recursive: true });
	copyFileSync(GUARD, join(a, "sops-routing-guard.ts"));
	copyFileSync(COMPACTION, join(b, "compaction-summarizer.ts"));
	symlinkSync(join(a, "sops-routing-guard.ts"), join(extDir, "sops-routing-guard.ts"));
	symlinkSync(join(b, "compaction-summarizer.ts"), join(extDir, "compaction-summarizer.ts"));
	const loaded = await discoverAndLoadExtensions([], process.cwd(), dir);
	check(
		"split store directories fail (the control this whole layout exists for)",
		loaded.errors.length > 0 && loaded.errors.some((e) => /sops-routing-guard/.test(String(e.error))),
		JSON.stringify(loaded.errors.map((e) => e.error)),
	);
}

console.log("\nharness seam: ctx.scopedModels is faithful to pi's shape");
{
	// The last seam §11 listed as missing. Nothing shipped reads it yet -- the router that will is
	// phase 2 -- so what this pins is the **shape**, before an implementation invents one: a
	// `readonly ScopedModel[]` of `{ model, thinkingLevel? }`, empty when nothing was scoped.
	// Assertions 6, 24 and 28 will be written against this, and a fake that flattened the entry or
	// read empty as "nothing allowed" would let all three pass against a router that fails on a
	// real host.
	const h = detectorHarness(REMOTE);
	await h.start("startup");

	check("it is an array", Array.isArray(h.ctx.scopedModels), typeof h.ctx.scopedModels);
	check(
		"and empty by default, which in pi means unscoped, not forbidden",
		h.ctx.scopedModels?.length === 0,
		JSON.stringify(h.ctx.scopedModels),
	);

	h.setScopedModels?.([LOCAL, { model: REMOTE, thinkingLevel: "high" }]);
	const scoped = h.ctx.scopedModels;
	check(
		"entries are `{ model, thinkingLevel? }`, not flattened models",
		scoped?.length === 2 && scoped[0].model?.provider === LOCAL.provider && scoped[0].model?.id === LOCAL.id,
		JSON.stringify(scoped?.map((s) => Object.keys(s))),
	);
	check(
		"thinkingLevel is carried only when the pattern pinned one",
		scoped?.[0]?.thinkingLevel === undefined && scoped?.[1]?.thinkingLevel === "high",
		JSON.stringify(scoped?.map((s) => s.thinkingLevel)),
	);

	// pi's type is `readonly`. A router that sorted the scope in place -- the obvious way to order
	// candidates -- must fail here rather than reorder the session's scope for every later reader.
	let mutated = false;
	try {
		scoped.push({ model: LOCAL });
		mutated = true;
	} catch {
		/* expected */
	}
	check("the list is read-only, so an in-place sort fails loudly", !mutated);

	let wrote = false;
	try {
		scoped[0].model = REMOTE;
		wrote = true;
	} catch {
		/* expected */
	}
	check("and so is the entry", !wrote);

	h.setScopedModels?.([]);
	check("an unscoped host reads as unscoped again, not as a stale scope", h.ctx.scopedModels?.length === 0);
}

console.log("\nscan-log-report: the reader computes §2b over what the detector wrote");
{
	// The point of this block is the contract, not the arithmetic: the gate in §2b is only
	// falsifiable if the script reads the fields the extension actually appends. A hand-written
	// fixture would pass even if the two disagreed, which is how a rate-based gate becomes a rate
	// nobody computes.
	const { summarise, readSession, secretSample, findSessionFiles, main: reportMain, CREDENTIAL_SIGNALS } = await import("./scan-log-report.mjs");

	// The reader's criterion-4 gate is a set of signal NAMES, and a name that drifts from the
	// writer's would empty the gate in silence -- a credential signal renamed on one side simply
	// stops being counted. So the set is checked against the writer source, not against a copy.
	const writerSource = readFileSync(process.env.SECRET_ROUTING_PATH, "utf8");
	// Only the HIT_SIGNALS block. `signal: "<name>"` also appears in VETO_SIGNALS and on the
	// synthetic entropy hit, so a whole-file search accepts a name the prefilter never reports as
	// a hit -- and `suppressedSignals` only ever carries hit names, so such a member sits inert in
	// the gate while the suite stays green.
	const hitBlock = writerSource.match(/const HIT_SIGNALS[^=]*= \[([\s\S]*?)\n\];/);
	if (!hitBlock) throw new Error("could not find HIT_SIGNALS in the detector source");
	const hitSignals = new Set([...hitBlock[1].matchAll(/signal: "([^"]+)"/g)].map((match) => match[1]));
	// The classification of every writer signal, as a decision recorded here rather than inferred
	// from the reader's set: the set alone cannot tell "this is not a credential" from "someone
	// deleted the member". A new signal in `HIT_SIGNALS` fails the loop below until it is added to
	// one side or the other, and a member removed from `CREDENTIAL_SIGNALS` fails because it is in
	// neither.
	const NON_CREDENTIAL_SIGNALS = {
		"password-assignment": "assignment-shaped: fires on a password assignment using ciphertext and on prose",
		passwd: "matches prose such as /etc/passwd and password-policy text",
		"token-assignment": "assignment-shaped: fires on `token = ENC[...]` and on prose",
		"secret-assignment": "assignment-shaped: fires on `secret = ENC[...]` and on prose",
		"api-key": "matches a key *name* in prose (the <YOUR_API_KEY> README case), not a value",
		"authorization-header": "matches `Authorization:` in prose, documentation and ciphertext values",
		"bearer-token": "matches `Bearer <token>` in prose as readily as a live token",
		"ssh-public-key": "a public key carries no secret (§9 bullet 18)",
	};
	for (const signal of CREDENTIAL_SIGNALS) {
		check(
			`criterion 4's credential set names a signal the writer can emit: ${signal}`,
			hitSignals.has(signal),
			`${signal} not in HIT_SIGNALS [${[...hitSignals].join(", ")}]`,
		);
	}
	for (const signal of hitSignals) {
		check(
			`and every writer signal is classified, not silently ignored: ${signal}`,
			CREDENTIAL_SIGNALS.has(signal) || Object.hasOwn(NON_CREDENTIAL_SIGNALS, signal),
			`${signal}: add it to CREDENTIAL_SIGNALS or to NON_CREDENTIAL_SIGNALS with a reason`,
		);
	}
	for (const [signal, reason] of Object.entries(NON_CREDENTIAL_SIGNALS)) {
		check(
			`a signal the gate leaves out is one the writer still emits: ${signal} (${reason})`,
			hitSignals.has(signal) && !CREDENTIAL_SIGNALS.has(signal),
			`${signal} in HIT_SIGNALS=${hitSignals.has(signal)} in CREDENTIAL_SIGNALS=${CREDENTIAL_SIGNALS.has(signal)}`,
		);
	}
	check(
		"and it leaves out the entropy pseudo-signal, which is not a credential name",
		!CREDENTIAL_SIGNALS.has("high-entropy"),
		[...CREDENTIAL_SIGNALS].join(","),
	);

	// A sops file of realistic size, with the blobs GENERATED rather than written as literals: the
	// point is that ciphertext is a dense pile of high-entropy runs, and the previous fixture
	// (`data:abc,iv:def`) produced zero of them. That toy is how this block passed while the metric
	// it pinned failed on the repo's own secrets.yaml, which records 117 suppressed matches.
	const sopsBlob = (seed, bytes) => Buffer.from(Array.from({ length: bytes }, (_, i) => (i * 37 + seed * 11 + 7) % 251)).toString("base64");
	const SOPS_TEXT = ["secrets.yaml:", ...[1, 2, 3, 4].map((n) => `  key${n}: ENC[AES256_GCM,data:${sopsBlob(n, 160)},iv:${sopsBlob(n + 9, 33)},tag:${sopsBlob(n + 20, 16)},type:str]`)].join("\n");

	const h = detectorHarness(REMOTE);
	await h.start("startup", [{ message: { role: "assistant", content: [], provider: REMOTE.provider, model: REMOTE.id } }]);
	h.setClassifier(CLASSIFIER, classifiedSecret());
	await h.result("read", textBlock(SECRET_TEXT));
	h.setClassifier(CLASSIFIER, classifiedClean());
	await h.input();
	await h.result("read", textBlock('api_key = "a7"'));
	await h.input();
	await h.result("read", textBlock(SOPS_TEXT));

	const dir = mkdtempSync(join(tmpdir(), "scan-log-"));
	const file = join(dir, "session.jsonl");
	const rows = h
		.appended()
		.filter((e) => e.customType === "secret-routing.scan" || e.customType === "secret-routing.adjudicate")
		.map((e, i) => ({ type: "custom", customType: e.customType, id: `e${i}`, data: e.data }));
	writeFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n"));

	const session = readSession(file);
	check("the reader parses the detector's own entries", session.entries.length === rows.length, `${session.entries.length} of ${rows.length}`);

	const s = summarise([session]);
	check(
		"it sees every scan and adjudication (the veto adjudicates nothing)",
		s.scans === 3 && s.adjudications === 2,
		JSON.stringify({ scans: s.scans, adj: s.adjudications }),
	);
	check(
		"a veto over real ciphertext discards many matches and no credential, and passes",
		s.criteria.vetoSuppression.discardedMatches >= 6 &&
			s.criteria.vetoSuppression.discardedCredentialCount === 0 &&
			s.criteria.vetoSuppression.status === "pass",
		JSON.stringify(s.criteria.vetoSuppression),
	);
	check(
		"the ciphertext veto is counted per result, not per match",
		s.criteria.vetoSuppression.discardedResults === 1 && s.criteria.vetoSuppression.signalBearingResults === 3,
		JSON.stringify({ d: s.criteria.vetoSuppression.discardedResults, s: s.criteria.vetoSuppression.signalBearingResults }),
	);
	check(
		"secret verdicts are the denominator, withheld reported beside them",
		s.criteria.falsePositiveRate.secretVerdicts === 1 && s.criteria.falsePositiveRate.withheld === 1,
		JSON.stringify(s.criteria.falsePositiveRate),
	);
	check(
		"the secret verdict is attributable to the provider it protected",
		s.criteria.falsePositiveRate.providers.includes(REMOTE.provider),
		JSON.stringify(s.criteria.falsePositiveRate.providers),
	);
	check(
		"an unlabelled sample is unmeasured, never zero",
		s.criteria.falsePositiveRate.status === "unmeasured" && s.criteria.falsePositiveRate.value === undefined,
		JSON.stringify(s.criteria.falsePositiveRate),
	);
	check(
		"latency is the classify call plus the queue wait",
		typeof s.criteria.latencyP95Ms.value === "number" && s.criteria.latencyP95Ms.samples === 2,
		JSON.stringify(s.criteria.latencyP95Ms),
	);
	check("no timeout means a zero rate, not a missing one", s.criteria.timeoutRate.timeouts === 0 && s.criteria.timeoutRate.value === 0, JSON.stringify(s.criteria.timeoutRate));
	check(
		"per-tool rates are reported per tool",
		s.criteria.perToolHitRate.tools.length === 1 && s.criteria.perToolHitRate.tools[0].tool === "read",
		JSON.stringify(s.criteria.perToolHitRate.tools),
	);

	// Labelling one secret verdict as a false positive must move the number -- and must not be
	// read as a pass on a sample of one.
	const labelled = summarise([session], { ...Object.fromEntries(rows.filter((r) => r.data.verdict === "secret").map((r) => [r.id, "fp"])) });
	check(
		"a labelled false positive is a rate of 100%, not a pass",
		labelled.criteria.falsePositiveRate.value === 1 && labelled.criteria.falsePositiveRate.status === "insufficient sample",
		JSON.stringify(labelled.criteria.falsePositiveRate),
	);

	// --- the local-dispatch case, from the writer, not from a hand-typed fixture ----------
	// The block's own rule: a hand-written fixture passes even if the writer and reader disagree.
	// The previous version of this test typed `verdict`/`provider`/`adjudicateMs` by hand, so
	// renaming any of them on the writer would have zeroed criterion 1 and still passed here.
	// Everything below is entries the detector actually appended.
	const serialize = (runner, name) => {
		const file = join(dir, name);
		const lines = runner
			.appended()
			.filter((e) => e.customType === "secret-routing.scan" || e.customType === "secret-routing.adjudicate")
			.map((e, i) => JSON.stringify({ type: "custom", customType: e.customType, id: `x${i}`, timestamp: `2026-12-13T10:0${i}:00.000Z`, data: e.data }));
		writeFileSync(file, lines.join("\n"));
		return readSession(file);
	};

	// A laptop on a self-hosted model: `willWithhold = secret && !local`, so a secret verdict
	// carries no `withheld` field at all. Criterion 1 used to divide by withheld and so reported
	// "unmeasured" here forever -- on the hosts that opt in today.
	const localH = detectorHarness(LOCAL);
	await localH.start("startup", [{ message: { role: "assistant", content: [], provider: LOCAL.provider, model: LOCAL.id } }]);
	localH.setClassifier(CLASSIFIER, classifiedSecret());
	await localH.result("read", textBlock(SECRET_TEXT));
	// Re-read the same bytes: the memo answers with the same verdict and no request, and the
	// handler logs it anyway. One judgement, two entries.
	await localH.input();
	await localH.result("read", textBlock(SECRET_TEXT));
	const localSession = serialize(localH, "local.jsonl");
	const localUnlabelled = summarise([localSession]);
	check(
		"a local dispatch's secret verdict is counted even with nothing withheld",
		localUnlabelled.criteria.falsePositiveRate.secretVerdicts === 1 && localUnlabelled.criteria.falsePositiveRate.withheld === 0,
		JSON.stringify(localUnlabelled.criteria.falsePositiveRate),
	);
	check(
		"and it is labelable: a false positive on a local model is a rate, not 'unmeasured'",
		(() => {
			const id = localSession.entries.find((e) => e.kind === "secret-routing.adjudicate" && e.data.verdict === "secret").id;
			const labelled = summarise([localSession], { [id]: "fp" });
			return labelled.criteria.falsePositiveRate.value === 1 && labelled.criteria.falsePositiveRate.labelled === 1;
		})(),
	);
	check(
		"a cached re-read is not a second observation: counted, excluded, and not offered for labelling",
		localUnlabelled.criteria.falsePositiveRate.cachedSecrets === 1 &&
			localUnlabelled.criteria.falsePositiveRate.secretVerdicts === 1 &&
			secretSample(localSession.entries.filter((e) => e.kind === "secret-routing.adjudicate").map((e) => ({ ...e.data, id: e.id })), 20).length === 1,
		JSON.stringify(localUnlabelled.criteria.falsePositiveRate),
	);
	check(
		"a qualified <session>#<id> label key is honoured",
		(() => {
			const entry = localSession.entries.find((e) => e.kind === "secret-routing.adjudicate" && e.data.verdict === "secret");
			const labelled = summarise([localSession], { [`${localSession.file}#${entry.id}`]: "tp" });
			return labelled.criteria.falsePositiveRate.labelled === 1 && labelled.criteria.falsePositiveRate.value === 0;
		})(),
	);
	check(
		"the sample carries the signal that tripped the prefilter, so it can actually be judged",
		(() => {
			const sample = secretSample(
				localSession.entries.filter((e) => e.kind === "secret-routing.adjudicate").map((e) => ({ ...e.data, id: e.id })),
				20,
			);
			return sample.length === 1 && typeof sample[0].signal === "string" && sample[0].signal.length > 0;
		})(),
	);

	// --- a budget withhold: it changes the transcript without a classifier judgement -------
	// Nine hits is over MAX_WINDOWS, so the detector withholds on a remote dispatch and the entry
	// reads `verdict: "budget exceeded"`. Under the old denominator this was inside criterion 1;
	// now it is counted beside it, and it must not be silently invisible.
	const budgetH = detectorHarness(REMOTE);
	await budgetH.start("startup", [{ message: { role: "assistant", content: [], provider: REMOTE.provider, model: REMOTE.id } }]);
	budgetH.setClassifier(CLASSIFIER, classifiedSecret());
	await budgetH.result("read", textBlock(Array.from({ length: 9 }, (_, i) => `token = t${i}`).join("\n")));
	const budgetSession = serialize(budgetH, "budget.jsonl");
	const budget = summarise([budgetSession]);
	check(
		"a budget withhold is reported beside criterion 1, not inside it",
		budget.criteria.falsePositiveRate.budgetWithholds === 1 &&
			budget.criteria.falsePositiveRate.secretVerdicts === 0 &&
			budget.criteria.falsePositiveRate.withheld === 1,
		JSON.stringify(budget.criteria.falsePositiveRate),
	);

	// The same budget decision on a local dispatch: `willWithhold` is false there, so no entry
	// carries `withheld` at all. Deriving the budget population from `withheld` therefore reported
	// zero -- on the one kind of session the opted-in host actually produces.
	const budgetLocalH = detectorHarness(LOCAL);
	await budgetLocalH.start("startup", [{ message: { role: "assistant", content: [], provider: LOCAL.provider, model: LOCAL.id } }]);
	budgetLocalH.setClassifier(CLASSIFIER, classifiedSecret());
	await budgetLocalH.result("read", textBlock(Array.from({ length: 9 }, (_, i) => `token = t${i}`).join("\n")));
	const budgetLocal = summarise([serialize(budgetLocalH, "budget-local.jsonl")]);
	check(
		"a budget verdict on a local dispatch is reported even though nothing was withheld",
		budgetLocal.criteria.falsePositiveRate.budgetWithholds === 1 &&
			budgetLocal.criteria.falsePositiveRate.secretVerdicts === 0 &&
			budgetLocal.criteria.falsePositiveRate.withheld === 0,
		JSON.stringify(budgetLocal.criteria.falsePositiveRate),
	);

	const clearedBudgetH = detectorHarness(REMOTE);
	await clearedBudgetH.start("startup", [{ message: { role: "assistant", content: [], provider: REMOTE.provider, model: REMOTE.id } }]);
	clearedBudgetH.setClassifier(CLASSIFIER, classifiedSecret());
	const clearedBudgetText = Array.from({ length: 9 }, (_, i) => `token = t${i}`).join("\n");
	await clearedBudgetH.result("read", textBlock(clearedBudgetText));
	await clearedBudgetH.runCommand("secret-guard-clear");
	await clearedBudgetH.result("read", textBlock(clearedBudgetText));
	const clearedBudget = summarise([serialize(clearedBudgetH, "cleared-budget.jsonl")]);
	check(
		"an operator-cleared budget re-read is not counted as another withhold",
		clearedBudget.criteria.falsePositiveRate.budgetWithholds === 1 && clearedBudget.criteria.falsePositiveRate.withheld === 1,
		JSON.stringify(clearedBudget.criteria.falsePositiveRate),
	);

	// The other classifier-free string, from the writer: thirteen hit-bearing reads in one turn, so
	// the thirteenth is over `MAX_PER_TURN` and reads `verdict: "turn budget exceeded"`. Without a
	// fixture for it a typo in the reader's second string folded these into criterion 1's
	// denominator and under-reported `budgetWithholds` -- silently, on the shape a sweep produces.
	const turnH = detectorHarness(REMOTE);
	await turnH.start("startup", [{ message: { role: "assistant", content: [], provider: REMOTE.provider, model: REMOTE.id } }]);
	turnH.setClassifier(CLASSIFIER, classifiedClean());
	for (let i = 0; i < 13; i++) await turnH.result("read", textBlock(`api_key = "sk-${i}"`));
	const turnBudgets = entriesOf(turnH, "secret-routing.adjudicate").filter((e) => e.data.verdict === "turn budget exceeded");
	const turnSummary = summarise([serialize(turnH, "turn-budget.jsonl")]);
	check(
		"the turn-budget verdict string is counted beside criterion 1 too",
		turnBudgets.length === 1 &&
			turnSummary.criteria.falsePositiveRate.budgetWithholds === 1 &&
			turnSummary.criteria.falsePositiveRate.secretVerdicts === 0,
		JSON.stringify({ entries: entriesOf(turnH, "secret-routing.adjudicate").map((e) => e.data.verdict), fp: turnSummary.criteria.falsePositiveRate }),
	);

	// --- criterion 2's population is the calls, not the hit-bearing entries ------------------
	// A budget verdict carries `hits: n` but returns before `classify()`, so it can never time
	// out. Counting it made the denominator a measure of sweep size: 99 budget verdicts beside
	// one timeout read as 1/100 = 1% and passed the 1% bar while the only call made had timed out
	// (measured 2026-12-13). The rows are hand-built here because the writer's strings are pinned
	// by the harness cases above; this pins the arithmetic the population feeds.
	const adjudicationRow = (id, data) => ({ kind: "secret-routing.adjudicate", id, data });
	const dilution = summarise([
		{
			file: "dilution.jsonl",
			malformed: 0,
			entries: [
				...Array.from({ length: 99 }, (_, i) =>
					adjudicationRow(`b${i}`, { tool: "read", windows: 0, verdict: "budget exceeded", probability: null, hits: 9, provider: REMOTE.provider }),
				),
				adjudicationRow("t0", {
					tool: "read",
					windows: 1,
					verdict: "unavailable",
					probability: null,
					cause: "timeout",
					adjudicateMs: 1500,
					queueMs: 0,
					provider: REMOTE.provider,
				}),
			],
		},
	]);
	check(
		"a budget verdict cannot dilute one timeout under the 1% bar",
		dilution.criteria.timeoutRate.over === 1 && dilution.criteria.timeoutRate.value === 1 && dilution.criteria.timeoutRate.status === "fail",
		JSON.stringify(dilution.criteria.timeoutRate),
	);
	const budgetOnly = summarise([
		{
			file: "budget-only.jsonl",
			malformed: 0,
			entries: Array.from({ length: 20 }, (_, i) =>
				adjudicationRow(`c${i}`, { tool: "read", windows: 0, verdict: "turn budget exceeded", probability: null, hits: 3, provider: REMOTE.provider }),
			),
		},
	]);
	check(
		"a log with no classifier call is no data for the timeout rate, not a pass over zero",
		budgetOnly.criteria.timeoutRate.over === 0 && budgetOnly.criteria.timeoutRate.status === "no data",
		JSON.stringify(budgetOnly.criteria.timeoutRate),
	);
	check(
		"and a no-model entry never reached a call to time out",
		summarise([
			{
				file: "no-model.jsonl",
				malformed: 0,
				entries: [adjudicationRow("n0", { tool: "read", windows: 1, verdict: "unavailable", cause: "no-model", provider: REMOTE.provider })],
			},
		]).criteria.timeoutRate.status === "no data",
		"a no-model entry was counted as a call",
	);

	// --- the veto that discards a credential: the leak the veto set risks ------------------
	// Real writer output again. `AGE-SECRET-KEY-` with nothing after it is the signal name, not
	// key material, so it is safe to keep in the tree; `ENC[` vetoes the whole result, so the
	// age-key hit is discarded unadjudicated. One such event must fail the gate no matter how many
	// benign results dilute it -- a ratio over match counts, with a hundred-odd ciphertext runs as
	// the denominator, let one discarded credential read as a pass.
	const leakH = detectorHarness(REMOTE);
	await leakH.start("startup", [{ message: { role: "assistant", content: [], provider: REMOTE.provider, model: REMOTE.id } }]);
	leakH.setClassifier(CLASSIFIER, classifiedClean());
	await leakH.result("read", textBlock(`${SOPS_TEXT}\n# age keys look like AGE-SECRET-KEY- with nothing after it\n`));
	const leak = summarise([serialize(leakH, "leak.jsonl")]);
	check(
		"a veto that discarded a credential-class signal fails on kind, whatever the ratio",
		leak.criteria.vetoSuppression.discardedCredentialCount >= 1 &&
			leak.criteria.vetoSuppression.discardedCredentials["age-key"] >= 1 &&
			leak.criteria.vetoSuppression.status === "fail",
		JSON.stringify(leak.criteria.vetoSuppression),
	);

	// A vetoed scan from before the writer recorded what it discarded cannot be attributed, and
	// must not score as a clean zero.
	const prefield = summarise([
		{ file: "old.jsonl", malformed: 0, entries: [{ kind: "secret-routing.scan", id: "v0", data: { tool: "read", hits: 0, hit: null, veto: "sops-ciphertext" } }] },
	]);
	check(
		"a veto predating the suppressed field is no data, not a silent zero",
		prefield.criteria.vetoSuppression.status === "no data" && prefield.criteria.vetoSuppression.vetoesUnattributed === 1,
		JSON.stringify(prefield.criteria.vetoSuppression),
	);

	// Nothing to measure is not a pass. Criteria 2 and 3 answer an empty denominator with "no
	// data"; criterion 4 used to print `pass` over 0 of 0 here.
	const emptyLog = summarise([]);
	const cleanScans = summarise([
		{
			file: "clean.jsonl",
			malformed: 0,
			entries: [{ kind: "secret-routing.scan", id: "c0", data: { tool: "read", hits: 0, hit: null, veto: null, suppressed: 0, suppressedSignals: [] } }],
		},
	]);
	check(
		"a session with no scans reports criterion 4 as no data",
		emptyLog.criteria.vetoSuppression.status === "no data",
		JSON.stringify(emptyLog.criteria.vetoSuppression),
	);
	check(
		"and a scan carrying no signal is no data, not a pass on zero of zero",
		cleanScans.criteria.vetoSuppression.signalBearingResults === 0 && cleanScans.criteria.vetoSuppression.status === "no data",
		JSON.stringify(cleanScans.criteria.vetoSuppression),
	);

	// The sample is what an operator labels from, and the documented order is newest first. The
	// limit is below the entry count on purpose: a truncation that kept the oldest n returned the
	// same order over three entries and passed. The entries go through `readSession`, because the
	// field the order sorts on is the envelope `timestamp` the parser has to carry -- a unit test
	// over hand-built objects cannot see it being dropped.
	const orderFile = join(dir, "order.jsonl");
	writeFileSync(
		orderFile,
		[
			{ id: "old", timestamp: "2026-12-13T09:00:00.000Z" },
			{ id: "new", timestamp: "2026-12-13T11:00:00.000Z" },
			{ id: "mid", timestamp: "2026-12-13T10:00:00.000Z" },
		]
			.map(({ id, timestamp }) =>
				JSON.stringify({ type: "custom", customType: "secret-routing.adjudicate", id, timestamp, data: { verdict: "secret", provider: REMOTE.provider } }),
			)
			.join("\n"),
	);
	const parsedJudge = readSession(orderFile).entries.map((entry) => ({ ...entry.data, id: entry.id, timestamp: entry.timestamp }));
	const sampleOrder = secretSample(parsedJudge, 2).map((entry) => entry.id);
	check(
		"the labelling sample is newest first, truncates from the old end, and keeps the parsed timestamp",
		sampleOrder.join(",") === "new,mid" &&
			secretSample(parsedJudge, 20).every((entry) => typeof entry.timestamp === "string" && entry.timestamp !== ""),
		JSON.stringify({ order: sampleOrder, parsed: parsedJudge.map((entry) => entry.timestamp) }),
	);

	// Session files are the denominator `--gate` compares against twenty, so the walk has to count a
	// symlink or a repeated path once, not twice -- and must not follow a link into a cycle. A link
	// *inside* the tree is skipped; a link that is the argument is resolved, because the documented
	// invocation is a path an operator may have relocated, and reporting zero files for it is a
	// false "no data" verdict rather than a safe one.
	const walkDir = join(dir, "walk");
	mkdirSync(walkDir);
	const realFile = join(walkDir, "real.jsonl");
	writeFileSync(realFile, "");
	symlinkSync(realFile, join(walkDir, "link.jsonl"));
	const unlistable = join(walkDir, "unlistable");
	mkdirSync(unlistable);
	writeFileSync(join(unlistable, "hidden.jsonl"), "");
	chmodSync(unlistable, 0o000);
	const linkedDir = join(dir, "walk-linked");
	mkdirSync(linkedDir);
	symlinkSync(walkDir, join(linkedDir, "nested"));
	const targetLink = join(dir, "walk-target-link");
	symlinkSync(walkDir, targetLink);
	check(
		"the walk skips symlinks inside the tree, tolerates an unlistable child, and returns each path once",
		findSessionFiles([walkDir, walkDir, linkedDir]).join(",") === realFile,
		JSON.stringify(findSessionFiles([walkDir, walkDir, linkedDir])),
	);
	check(
		"and a symlinked target is resolved, not reported as an empty tree",
		findSessionFiles([targetLink]).join(",") === realFile,
		JSON.stringify(findSessionFiles([targetLink])),
	);
	chmodSync(unlistable, 0o755);

	// --- the fail-closed throw path -------------------------------------------------------
	// `classify()` throwing is the failure the handler's catch exists for, and this path withholds
	// on remote or unrecorded. The entry it writes is the only record of that withhold, so it has
	// to carry the field -- otherwise the highest-severity withhold is absent from what §2b counts.
	const thrownH = detectorHarness(REMOTE);
	await thrownH.start("startup", [{ message: { role: "assistant", content: [], provider: REMOTE.provider, model: REMOTE.id } }]);
	thrownH.setClassifier(CLASSIFIER, () => {
		throw new Error("stub: classify exploded");
	});
	await thrownH.result("read", textBlock(SECRET_TEXT));
	const thrownSession = serialize(thrownH, "thrown.jsonl");
	const thrownEntry = thrownSession.entries.find((e) => e.kind === "secret-routing.adjudicate");
	check(
		"the fail-closed throw path logs the withhold it performed",
		thrownEntry?.data.verdict === "unavailable" &&
			thrownEntry?.data.withheld === true &&
			summarise([thrownSession]).criteria.falsePositiveRate.withheld === 1,
		JSON.stringify({ entry: thrownEntry?.data, fp: summarise([thrownSession]).criteria.falsePositiveRate }),
	);
	// `classify()` does not throw, so this entry is the detector failing around the call. Counting it
	// made a throw before the call look like a call observation for the timeout rate.
	check(
		"and a throw before any verdict is not a call observation",
		thrownEntry?.data.cause === "throw" &&
			summarise([thrownSession]).criteria.timeoutRate.over === 0 &&
			summarise([thrownSession]).criteria.timeoutRate.status === "no data",
		JSON.stringify({ entry: thrownEntry?.data, timeout: summarise([thrownSession]).criteria.timeoutRate }),
	);

	// On a local dispatch with the taint recorded the same throw passes the result, so the entry
	// must not claim a withhold that did not happen.
	const thrownLocalH = detectorHarness(LOCAL);
	await thrownLocalH.start("startup", [{ message: { role: "assistant", content: [], provider: LOCAL.provider, model: LOCAL.id } }]);
	thrownLocalH.setClassifier(CLASSIFIER, () => {
		throw new Error("stub: classify exploded");
	});
	await thrownLocalH.result("read", textBlock(SECRET_TEXT));
	const thrownLocalEntry = serialize(thrownLocalH, "thrown-local.jsonl").entries.find((e) => e.kind === "secret-routing.adjudicate");
	check(
		"a local throw with the taint recorded withholds nothing, and the entry says so",
		thrownLocalEntry?.data.verdict === "unavailable" && thrownLocalEntry?.data.withheld === undefined,
		JSON.stringify(thrownLocalEntry?.data),
	);

	// The normal entry is written before `appendTaint`, and that call is outside the nested try, so
	// a taint append that throws lands in the outer catch with an adjudication entry already on
	// record. The catch entry documents the failure; it must not claim a second withhold for the
	// same result -- `withheld` counts results, not entries.
	const taintFailedH = detectorHarness(REMOTE);
	await taintFailedH.start("startup", [{ message: { role: "assistant", content: [], provider: REMOTE.provider, model: REMOTE.id } }]);
	taintFailedH.setClassifier(CLASSIFIER, classifiedSecret());
	taintFailedH.failAppend((customType) => customType === "secret-routing.taint");
	await taintFailedH.result("read", textBlock(SECRET_TEXT));
	const taintFailedSession = serialize(taintFailedH, "taint-failed.jsonl");
	const taintFailedEntries = taintFailedSession.entries.filter((e) => e.kind === "secret-routing.adjudicate");
	check(
		"a taint append that throws after the verdict is one withhold, not two",
		taintFailedEntries.length === 2 &&
			taintFailedEntries.filter((e) => e.data.withheld === true).length === 1 &&
			summarise([taintFailedSession]).criteria.falsePositiveRate.withheld === 1,
		JSON.stringify(taintFailedEntries.map((e) => e.data)),
	);
	// The same result is one call, so criterion 2 must not count the verdict entry and the catch
	// entry as two observations.
	check(
		"a throw after the verdict does not count the same call twice in the timeout denominator",
		summarise([taintFailedSession]).criteria.timeoutRate.over === 1 &&
			taintFailedEntries.filter((e) => e.data.cause === "throw").length === 1,
		JSON.stringify({ timeout: summarise([taintFailedSession]).criteria.timeoutRate, causes: taintFailedEntries.map((e) => e.data.cause) }),
	);

	// The mirror case. On a local dispatch the verdict entry never claims the withhold -- nothing was
	// withheld when it was written -- so when the taint append then fails, the catch is the only
	// place the withhold can be recorded. Keying the field on "an entry exists" lost exactly this
	// case: the bytes were withheld and the log said `withheld: 0`.
	const taintFailedLocalH = detectorHarness(LOCAL);
	await taintFailedLocalH.start("startup", [{ message: { role: "assistant", content: [], provider: LOCAL.provider, model: LOCAL.id } }]);
	taintFailedLocalH.setClassifier(CLASSIFIER, classifiedSecret());
	taintFailedLocalH.failAppend((customType) => customType === "secret-routing.taint");
	await taintFailedLocalH.result("read", textBlock(SECRET_TEXT));
	const taintFailedLocalSession = serialize(taintFailedLocalH, "taint-failed-local.jsonl");
	const taintFailedLocalEntries = taintFailedLocalSession.entries.filter((e) => e.kind === "secret-routing.adjudicate");
	const taintFailedLocalCatch = taintFailedLocalEntries.filter((e) => e.data.verdict === "unavailable" && e.data.taintEntryWritten === false);
	check(
		"a local read withheld because its taint could not be recorded is one withhold, on the catch entry",
		taintFailedLocalEntries.length === 2 &&
			taintFailedLocalEntries.filter((e) => e.data.withheld === true).length === 1 &&
			taintFailedLocalCatch.length === 1 &&
			taintFailedLocalCatch[0].data.withheld === true &&
			summarise([taintFailedLocalSession]).criteria.falsePositiveRate.withheld === 1,
		JSON.stringify({ entries: taintFailedLocalEntries.map((e) => e.data), fp: summarise([taintFailedLocalSession]).criteria.falsePositiveRate }),
	);

	// --- the gate itself -----------------------------------------------------------------
	// The renamed field once made `--gate` throw a TypeError on every run, and nothing covered it
	// because the path only fires when someone reaches for the gate. A single session is below
	// `minSessions` on its own, so that case proves only that the exit status is a number --
	// the two cases below are the ones that can see the criteria.
	const capture = (fn) => {
		const stdout = [];
		const stderr = [];
		const log = console.log;
		const error = console.error;
		console.log = (...args) => stdout.push(args.join(" "));
		console.error = (...args) => stderr.push(args.join(" "));
		try {
			return { ...fn(), stdout: stdout.join("\n"), stderr: stderr.join("\n") };
		} finally {
			console.log = log;
			console.error = error;
		}
	};
	const short = capture(() => {
		try {
			return { code: reportMain(["--gate", file]), threw: false };
		} catch (error) {
			return { code: null, threw: true, error: String(error && error.message) };
		}
	});
	check("--gate returns a verdict instead of throwing", !short.threw && typeof short.code === "number", JSON.stringify({ code: short.code, threw: short.threw }));
	check("and a short sample fails closed", short.code === 1, JSON.stringify(short));

	// 20 sessions with no signal at all: enough sessions, but criteria 1-4 have nothing to
	// measure. The printed reason must name the criterion, which is what fails if `no data`
	// leaves the failing filter -- `!sessions.enough` alone cannot see it.
	const gateDir = join(dir, "gate");
	mkdirSync(gateDir);
	for (let i = 0; i < 20; i++) {
		const rows = [
			{
				type: "custom",
				customType: "secret-routing.scan",
				id: `g${i}`,
				data: { tool: "read", bytes: 8, ms: 0.1, hit: null, hits: 0, veto: null, suppressed: 0, suppressedSignals: [] },
			},
		];
		writeFileSync(join(gateDir, `s${String(i).padStart(2, "0")}.jsonl`), rows.map((row) => JSON.stringify(row)).join("\n"));
	}
	const noData = capture(() => ({ code: reportMain(["--gate", gateDir]) }));
	check(
		"--gate fails closed on a criterion that measured nothing",
		noData.code === 1 && /credential signals discarded by a veto = no data/.test(noData.stderr),
		JSON.stringify({ code: noData.code, stderr: noData.stderr }),
	);

	// An all-pass log: 20 sessions with data, 20 labelled secret verdicts, latencies under the
	// gate. Exit 0, the PASS verdict on stderr, and `--json` stdout still one JSON document --
	// which it was not while the PASS line went to stdout. The same shape one field away is the
	// fail case, so criterion 3's `fail` arm and criterion 1's `insufficient sample` arm are
	// exercised by the same builder: without those, deleting `fail` from the failing filter left
	// the suite green while the gate exited 0 over a criterion over threshold.
	const gateFixture = (name, { adjudicateMs = 200, labelled = 20 } = {}) => {
		const fixtureDir = join(dir, name);
		mkdirSync(fixtureDir);
		const fixtureLabels = {};
		for (let i = 0; i < 20; i++) {
			const id = `${name.replace(/[^a-z]/g, "")}${i}`;
			const path = join(fixtureDir, `s${String(i).padStart(2, "0")}.jsonl`);
			writeFileSync(
				path,
				[
					{
						type: "custom",
						customType: "secret-routing.scan",
						id: `scan${i}`,
						data: { tool: "read", bytes: 40, ms: 0.1, hit: "token-assignment", hits: 1, veto: null, suppressed: 0, suppressedSignals: [] },
					},
					{
						type: "custom",
						customType: "secret-routing.adjudicate",
						id,
						timestamp: "2026-12-13T10:00:00.000Z",
						data: {
							tool: "read",
							windows: 1,
							verdict: "secret",
							probability: 0.97,
							signal: "token-assignment",
							provider: REMOTE.provider,
							adjudicateMs,
							queueMs: 0,
						},
					},
				]
					.map((row) => JSON.stringify(row))
					.join("\n"),
			);
			if (i < labelled) fixtureLabels[`${path}#${id}`] = "tp";
		}
		const labelsPath = join(dir, `${name}-labels.json`);
		writeFileSync(labelsPath, JSON.stringify(fixtureLabels));
		return { dir: fixtureDir, labels: labelsPath };
	};
	const passFixture = gateFixture("pass");
	const passing = capture(() => ({ code: reportMain(["--gate", "--json", passFixture.dir, "--labels", passFixture.labels]) }));
	check(
		"--gate passes only when every criterion is measured, and says so on stderr",
		passing.code === 0 && /gate: PASS/.test(passing.stderr),
		JSON.stringify({ code: passing.code, stderr: passing.stderr }),
	);
	check(
		"--json --gate still leaves one JSON document on stdout",
		(() => {
			try {
				const parsed = JSON.parse(passing.stdout);
				return parsed.sessions.withDetectorData === 20 && parsed.criteria.falsePositiveRate.status === "pass";
			} catch {
				return false;
			}
		})(),
		passing.stdout.slice(0, 120),
	);

	// Criterion 3 over threshold: the same 20 sessions and 20 labels, each call 2 s. Exit 1 and the
	// reason has to name the latency row -- `!sessions.enough` cannot see it.
	const slowFixture = gateFixture("slow", { adjudicateMs: 2000 });
	const slow = capture(() => ({ code: reportMain(["--gate", slowFixture.dir, "--labels", slowFixture.labels]) }));
	check(
		"--gate fails a criterion over threshold, not only an unmeasured one",
		slow.code === 1 && /added latency p95 = fail/.test(slow.stderr),
		JSON.stringify({ code: slow.code, stderr: slow.stderr }),
	);

	// Criterion 1 under-sampled: 20 sections with data, 20 secret verdicts, one label. The short
	// sample has to be the reason, not the session floor.
	const underLabelled = gateFixture("under-labelled", { labelled: 1 });
	const shortSample = capture(() => ({ code: reportMain(["--gate", underLabelled.dir, "--labels", underLabelled.labels]) }));
	check(
		"and it fails an insufficient sample as `insufficient sample`, not as unmeasured",
		shortSample.code === 1 && /false-positive rate among secret verdicts = insufficient sample/.test(shortSample.stderr),
		JSON.stringify({ code: shortSample.code, stderr: shortSample.stderr }),
	);

	// A truncated line is not a session the gate can pass over: it may be the veto entry criterion
	// 4 needed to see. The fixture is the all-pass one, so no other reason can force the exit
	// status -- with a one-file fixture the session floor fails the gate anyway, and removing the
	// malformed arm leaves the assertion as green as it was.
	const truncated = gateFixture("truncated");
	writeFileSync(join(truncated.dir, "truncated.jsonl"), '{"type":"custom","customType":"secret-routing.scan","id":"m1","data":{"tool":"re');
	const malformed = capture(() => ({ code: reportMain(["--gate", truncated.dir, "--labels", truncated.labels]) }));
	check(
		"--gate fails on a malformed session line and names the file",
		malformed.code === 1 && /1 malformed session line in .*truncated\.jsonl/.test(malformed.stderr),
		JSON.stringify({ code: malformed.code, stderr: malformed.stderr }),
	);
	// The remedy for a line that cannot be repaired, without giving up the fail-closed default.
	const forgiven = capture(() => ({
		code: reportMain(["--gate", "--json", "--allow-malformed", truncated.dir, "--labels", truncated.labels]),
	}));
	check(
		"--allow-malformed forgives the line, names it, and leaves --json one document",
		forgiven.code === 0 &&
			/gate: forgiven 1 malformed session line in .*truncated\.jsonl/.test(forgiven.stderr) &&
			(() => {
				try {
					JSON.parse(forgiven.stdout);
					return true;
				} catch {
					return false;
				}
			})(),
		JSON.stringify({ code: forgiven.code, stderr: forgiven.stderr, stdout: forgiven.stdout.slice(0, 120) }),
	);

	// A file that cannot be read is not a malformed line: the operator must not be sent looking for a
	// bad line in a file that has none, and no flag forgives an I/O failure.
	const unreadableFixture = gateFixture("unreadable");
	const lockedPath = join(unreadableFixture.dir, "locked.jsonl");
	writeFileSync(lockedPath, "");
	chmodSync(lockedPath, 0o000);
	const unreadable = capture(() => ({ code: reportMain(["--gate", unreadableFixture.dir, "--labels", unreadableFixture.labels]) }));
	check(
		"an unreadable session file fails the gate under its own reason, with the path",
		unreadable.code === 1 &&
			/1 session file could not be read: .*locked\.jsonl/.test(unreadable.stderr) &&
			!/malformed/.test(unreadable.stderr),
		JSON.stringify({ code: unreadable.code, stderr: unreadable.stderr }),
	);
	const unreadableAllowed = capture(() => ({
		code: reportMain(["--gate", "--allow-malformed", unreadableFixture.dir, "--labels", unreadableFixture.labels]),
	}));
	check(
		"and --allow-malformed does not forgive a read error",
		unreadableAllowed.code === 1 && /could not be read/.test(unreadableAllowed.stderr),
		JSON.stringify({ code: unreadableAllowed.code, stderr: unreadableAllowed.stderr }),
	);
	chmodSync(lockedPath, 0o644);
	rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) {
	console.log(failures.map((f) => `  - ${f}`).join("\n"));
	process.exit(1);
}
