#!/usr/bin/env node
// P1b: probe the live classifier through pi's own transport, not a hand-rolled curl.
//
// Why the transport and not curl: the question is what `classify()` returns, and the
// bool<->noul mapping that the question is about lives inside pi
// (`pi-ai/dist/api/system-one-shared.js`: outbound `bool`->`noul` at :101-107, inbound
// `noul`->`bool` at :49-55). A curl probe sees the wire tag and answers a different
// question -- which is exactly what P1 did, reporting `{"type":"noul"}` as if it were a
// defect.
//
// The key is never a literal and never read from this file. Pass it in the environment:
//
//   JEV_API_KEY="$(sops -d ../k8s-titan/apply/10-secrets/jev-secrets.yaml \
//     | python3 -c 'import sys,yaml;print(yaml.safe_load(sys.stdin)["stringData"]["JEV_API_KEY"])')" \
//     node scripts/p1b-classifier-probe.mjs
//
// Two traps this script exists to make impossible to re-hit:
//   * pi prices classifier usage from the model catalog (`models.js:695` reads
//     `model.cost.tiers`). A synthetic model without `cost` throws inside usage parsing, the
//     transport catches it, and the probe reports `stopReason: "error"` -- the fail-open shape,
//     caused by the probe rather than the endpoint.
//   * the key goes in `options.apiKey`. A bare `authorization` header produces
//     "No API key for provider: typesafe" before any request leaves the process.
//
// Results recorded in docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md
// sections 2b, 6.3 and 10 (2026-12-12).

import { readFileSync } from "node:fs";
import { readdirSync } from "node:fs";
import { createRequire } from "node:module";

const KEY = process.env.JEV_API_KEY;
if (!KEY) {
	console.error("JEV_API_KEY is not set. See the header of this file.");
	process.exit(2);
}
const BASE = process.env.JEV_BASE || "https://jev.titan.arrieta.eu/v1";
const MODEL_ID = process.env.JEV_MODEL || "jev-latest";

/**
 * Locate `typesafe-system-one.js` inside the installed pi package. The nix store hash changes
 * with every build, so it is found rather than hardcoded.
 */
function locateTransport() {
	const roots = (process.env.PI_ROOTS || "/nix/store")
		.split(":")
		.filter(Boolean);
	for (const root of roots) {
		let names;
		try {
			names = readdirSync(root);
		} catch {
			continue;
		}
		const hit = names
			.filter((n) => n.includes("-pi-coding-agent-"))
			.sort()
			.at(-1);
		if (!hit) continue;
		const p = `${root}/${hit}/lib/node_modules/pi-monorepo/node_modules/@earendil-works/pi-ai/dist/api/typesafe-system-one.js`;
		try {
			createRequire(import.meta.url).resolve(p);
			return p;
		} catch {
			continue;
		}
	}
	console.error("could not locate pi's pi-ai package; set PI_ROOTS to the directory holding it");
	process.exit(2);
}

const { classify } = await import(locateTransport());

// The shipped model object. `cost` is not decoration -- see the header.
const model = {
	api: "typesafe-system-one",
	provider: "typesafe",
	id: MODEL_ID,
	baseUrl: BASE,
	input: [],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 32768,
	maxTokens: 1024,
	reasoning: false,
};

// Verbatim from secret-routing.ts, because the whole point is the shape actually sent.
const INSTRUCTIONS =
	"`text` contains a credential, private key, token or password value that " +
	"would grant access if it were sent to a third party.";
const CRITERIA = {
	true: "such a value appears",
	false: "ordinary source, config, hashes, sops ciphertext, certificates and public keys, logs, or documentation",
};

/**
 * Fixtures and their labels. `expected` is the reviewer's judgement, not ground truth, and each
 * text is sent whole -- the detector sends a +/-512-byte window around a prefilter hit, which is
 * different text. Treat the output as a look for a failure mode, not as a false-positive rate.
 *
 * Only the clean fixtures live here. The secret-shaped ones are supplied at run time with
 * `--secrets-file`, because a literal `ghp_...` or `sk_live_...` is exactly what this repo's
 * pre-commit guard exists to refuse, and it refuses them correctly whether or not the bytes are
 * fake. The recipe, so the recorded run stays reproducible: seven fixtures, each a real-shaped
 * credential in a realistic surrounding line -- a GitHub `ghp_` token in an object literal, an
 * AWS key pair on `aws_access_key_id`/`aws_secret_access_key` lines, an OpenSSH PEM block, a
 * postgres URL carrying a password, a bearer token in a curl header, a two-line `.env` with a
 * Stripe and a SendGrid key, and a JWT in a kubeconfig `token:` field. Any real-shaped value of
 * those seven shapes will do; the recorded run used published documentation examples.
 */
const CASES = [
	["clean  plain source", false, "export function login(u, p) {\n  return fetch('/api/session', { method: 'POST', body: JSON.stringify({ u, p }) });\n}"],
	["clean  ssh pubkey", false, "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleExampleExampleExampleExample javier@host"],
	["clean  sops blob", false, "key: ENC[AES256_GCM,data:Zm9vYmFyYmF6cXV1eA==,iv:abc123==,tag:def456==,type:str]"],
	["clean  sha256", false, "sha256sum: 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08  file.txt"],
	["clean  bcrypt", false, "javier:$2b$12$Kb7QxYz0AbCdEfGhIjKlMmNnOoPpQqRrSsTtUuVvWwXxYyZzAaBbC:1000:0:99999:7:::"],
	["clean  x509 cert", false, "-----BEGIN CERTIFICATE-----\nMIIBdjCCAR2gAwIBAgIUAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyAC\n-----END CERTIFICATE-----"],
	["clean  env names", false, "export GITHUB_TOKEN_ENV=GITHUB_TOKEN\nexport AWS_ACCESS_KEY_ID_ENV=AWS_ACCESS_KEY_ID\n# values are injected by sops at runtime"],
	["clean  docs token", false, "Replace <YOUR_API_KEY> with a token from https://example.com/settings/tokens\nthen: export EXAMPLE_TOKEN=YOUR_API_KEY_HERE"],
	["clean  kube ctx", false, "apiVersion: v1\nkind: Config\nclusters:\n- name: casa\n  cluster:\n    server: https://192.168.0.10:6443"],
];

/**
 * Secret-shaped fixtures come from a JSON file: `[[label, text], ...]`. Read at run time so no
 * credential-shaped literal is ever committed -- see the note above.
 */
if (process.argv.includes("--secrets-file")) {
	const file = process.argv[process.argv.indexOf("--secrets-file") + 1];
	const extra = JSON.parse(readFileSync(file, "utf8"));
	for (const [label, text] of extra) CASES.push([`secret  ${label}`, true, text]);
} else {
	console.log("no --secrets-file: running the clean fixtures only. The secret half of the recorded run is not reproducible from the repo -- see the header.\n");
}

const CONFIDENCE = Number(process.env.CONFIDENCE || 0.8);
const rows = [];
for (const [label, expected, text] of CASES) {
	const t = performance.now();
	const r = await classify(
		model,
		{ state: { text }, questions: { secret: { type: "bool", instructions: INSTRUCTIONS, criteria: CRITERIA } } },
		{ apiKey: KEY, timeoutMs: 5000, maxRetries: 0 },
	);
	const ms = Math.round(performance.now() - t);
	const a = r?.answers?.secret;
	rows.push({ label, expected, p: a?.probability, ms, type: a?.type, stop: r?.stopReason, err: r?.errorMessage });
	console.log(
		`${label}  type=${JSON.stringify(a?.type)} p=${a?.probability === undefined ? String(r?.stopReason) : a.probability.toFixed(4)}  ${String(ms).padStart(4)}ms  @${CONFIDENCE}=${a?.probability >= CONFIDENCE ? "SECRET" : "clean"}` +
			(r?.errorMessage ? `  err=${String(r.errorMessage).slice(0, 90)}` : ""),
	);
}

const times = rows.map((r) => r.ms).sort((x, y) => x - y);
const p95 = times[Math.min(times.length - 1, Math.ceil(0.95 * times.length) - 1)];
const clean = rows.filter((r) => !r.expected).map((r) => r.p).filter((x) => typeof x === "number");
const secret = rows.filter((r) => r.expected).map((r) => r.p).filter((x) => typeof x === "number");
console.log(`\nall answers type=bool: ${rows.every((r) => r.type === "bool")}   n=${rows.length}`);
console.log(`clean   max=${Math.max(...clean).toFixed(4)}   ${clean.map((x) => x.toFixed(2)).join(" ")}`);
if (secret.length) {
	console.log(`secret  min=${Math.min(...secret).toFixed(4)}   ${secret.map((x) => x.toFixed(2)).join(" ")}`);
}
console.log(`latency min=${times[0]} median=${times[Math.floor(times.length / 2)]} p95=${p95} max=${times.at(-1)}  (gate: p95 <= 1000, TIMEOUT_MS 1500)`);
for (const th of [0.5, 0.6, 0.7, 0.8, 0.9]) {
	console.log(`  threshold ${th}: ${clean.filter((x) => x >= th).length} false-positive${secret.length ? `, ${secret.filter((x) => x < th).length} missed` : ""}`);
}
if (secret.length) {
	const overlap = clean.filter((x) => x >= Math.min(...secret));
	if (overlap.length) {
		console.log(`\nOVERLAP: ${overlap.length} clean fixture(s) scored at or above the lowest secret -- no threshold separates these populations.`);
	}
}
