// Behavioural tests for the vendored outbound commit guard
// (modules/home-manager/pi/extensions/pi-secret-guard*.ts).
//
// The guard must stop blocking SOPS-encrypted Kubernetes Secrets (whose `password`
// key is legitimate ciphertext) while still hard-blocking plaintext credentials,
// unencrypted values, and SOPS files whose metadata or recipients do not validate.
//
// Run it via scripts/pi-secret-guard-tests.sh (sets SCANNER_PATH/COMMIT_GUARD_PATH).

import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

// Keep fixture commits independent of hooks installed in the developer's
// global Git configuration; the tests exercise the scanner, not those hooks.
process.env.GIT_CONFIG_GLOBAL = "/dev/null";
process.env.GIT_CONFIG_NOSYSTEM = "1";

const SCANNER = process.env.SCANNER_PATH;
if (!SCANNER) throw new Error("SCANNER_PATH must point at pi-secret-guard-scanner.ts");
const COMMIT_GUARD = process.env.COMMIT_GUARD_PATH;
if (!COMMIT_GUARD) throw new Error("COMMIT_GUARD_PATH must point at pi-secret-guard.ts");
const PI_MODULE = process.env.PI_MODULE ?? "@earendil-works/pi-coding-agent";

const scanner = await import(SCANNER);
const { discoverAndLoadExtensions } = await import(PI_MODULE);

let pass = 0;
let fail = 0;
function check(name, ok, detail) {
	if (ok) {
		pass++;
		console.log(`  ok    ${name}`);
	} else {
		fail++;
		console.log(`  FAIL  ${name}${detail ? ` -- ${detail}` : ""}`);
	}
}

const RECIPIENT_A = "age1yfepnl4l5rc5g9a0ap8dvh3a3tkl9wakmycqdnfu2c6jettrkqxqnvvv7m";
const RECIPIENT_B = "age1m5w6y8mh0cq00w8k3du5fk3ct92pyr5z3kdy9ww5w7avgwycgdtq2ezmt3";
const SOPS_CFG = `creation_rules:\n  - path_regex: secrets\\/.*\\.ya?ml$\n    key_groups:\n      - age:\n        - ${RECIPIENT_A} # deployment\n        - ${RECIPIENT_B} # workspace\n    encrypted_regex: "^(data|stringData)$"\n`;

function sopsYaml(values, recipients = [RECIPIENT_A, RECIPIENT_B], overrides = {}) {
	const data = values.map(([key, value]) => `    ${key}: ${value}`).join("\n");
	const age = recipients
		.map(
			(recipient) =>
				`        - enc: |\n            -----BEGIN AGE ENCRYPTED FILE-----\n            ZmFrZQ==\n            -----END AGE ENCRYPTED FILE-----\n          recipient: ${recipient}`,
		)
		.join("\n");
	const metadata = [
		"sops:",
		"    age:",
		age,
		`    mac: ${overrides.mac ?? "ENC[AES256_GCM,data:macdata,iv:ivdata,tag:tagdata,type:str]"}`,
		`    version: ${overrides.version ?? "3.13.3"}`,
	].join("\n");
	return `apiVersion: v1\nkind: Secret\nmetadata:\n    name: test\ntype: Opaque\ndata:\n${data}\n${overrides.omitMetadata ? "" : `${metadata}\n`}`;
}

function setup(content, cfg = SOPS_CFG, relPath = "secrets/test.yaml") {
	const root = mkdtempSync(join(tmpdir(), "commit-guard-test-"));
	mkdirSync(join(root, relPath, ".."), { recursive: true });
	writeFileSync(join(root, ".sops.yaml"), cfg);
	writeFileSync(join(root, relPath), content);
	spawnSync("git", ["init", "-q"], { cwd: root });
	const diff = spawnSync("git", ["diff", "--no-index", "--unified=0", "/dev/null", relPath], {
		cwd: root,
		encoding: "utf8",
	}).stdout;
	return { root, relPath, diff };
}

function findingsFor(content, cfg, options = {}) {
	const t = setup(content, cfg, options.relPath);
	try {
		return scanner.scanDiffForSecrets(t.diff, { root: t.root });
	} finally {
		rmSync(t.root, { recursive: true, force: true });
	}
}

function runGit(cwd, args) {
	const result = spawnSync("git", args, { cwd, encoding: "utf8" });
	if (result.status !== 0) {
		throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
	}
	return result.stdout;
}

function commitIn(cwd, message) {
	runGit(cwd, ["-c", "user.name=commit-guard-test", "-c", "user.email=test@example.invalid", "commit", "-qm", message]);
}

function stagedFindings(stagedContent, workingContent) {
	const root = mkdtempSync(join(tmpdir(), "commit-guard-index-"));
	try {
		mkdirSync(join(root, "secrets"), { recursive: true });
		writeFileSync(join(root, ".sops.yaml"), SOPS_CFG);
		writeFileSync(join(root, "secrets/test.yaml"), stagedContent);
		spawnSync("git", ["init", "-q"], { cwd: root });
		runGit(root, ["add", ".sops.yaml", "secrets/test.yaml"]);
		// Unstaged edit after `git add`: the commit (and diff) still use the index.
		writeFileSync(join(root, "secrets/test.yaml"), workingContent);
		const diff = runGit(root, ["diff", "--cached", "--no-color", "--unified=0"]);
		return scanner.scanDiffForSecrets(diff, { root, source: "index" });
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

function headFindings(committedContent, workingContent) {
	const root = mkdtempSync(join(tmpdir(), "commit-guard-head-"));
	try {
		mkdirSync(join(root, "secrets"), { recursive: true });
		writeFileSync(join(root, ".sops.yaml"), SOPS_CFG);
		spawnSync("git", ["init", "-q"], { cwd: root });
		runGit(root, ["add", ".sops.yaml"]);
		commitIn(root, "base");
		writeFileSync(join(root, "secrets/test.yaml"), committedContent);
		runGit(root, ["add", "secrets/test.yaml"]);
		commitIn(root, "secret");
		// Dirty working tree after the commit: HEAD still holds committedContent.
		writeFileSync(join(root, "secrets/test.yaml"), workingContent);
		const diff = runGit(root, ["diff", "HEAD~1..HEAD", "--no-color", "--unified=0"]);
		return scanner.scanDiffForSecrets(diff, { root, source: "head" });
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

console.log("\ncommit secret guard: SOPS ciphertext acceptance");
{
	const enc = "ENC[AES256_GCM,data:abc,iv:def,tag:ghi,type:str]";
	check("valid SOPS file with matching recipients and ciphertext is allowed", findingsFor(sopsYaml([["username", enc], ["password", enc]])).length === 0);
	check("plaintext password value is still blocked", findingsFor(sopsYaml([["password", "hunter2hunter2"]])).length > 0);
	check(
		"valid SOPS file with one plaintext line beside ciphertext still blocks",
		findingsFor(sopsYaml([["username", enc], ["password", "hunter2hunter2"]])).length > 0,
	);
	check("ciphertext without SOPS metadata is blocked", findingsFor(sopsYaml([["password", enc]], undefined, { omitMetadata: true })).length > 0);
	check(
		"SOPS metadata with a non-ciphertext MAC is blocked",
		findingsFor(sopsYaml([["password", enc]], undefined, { mac: "not-encrypted" })).length > 0,
	);
	check(
		"recipients not matching .sops.yaml are blocked",
		findingsFor(sopsYaml([["password", enc]], [RECIPIENT_A, "age1extrarecipient000000000000000000000000000000000000000"])).length > 0,
	);
	check(
		"subsets of .sops.yaml recipients are blocked",
		findingsFor(sopsYaml([["password", enc]], [RECIPIENT_A])).length > 0,
	);
	check(
		"missing .sops.yaml is blocked",
		findingsFor(sopsYaml([["password", enc]]), "").length > 0,
	);
	check(
		"path not matched by any creation rule is blocked",
		findingsFor(sopsYaml([["password", enc]]), SOPS_CFG, { relPath: "other/test.yaml" }).length > 0,
	);
	// Assemble the plaintext fixture from parts so this test file does not itself
	// contain a password-assignment line the guard would (rightly) flag.
	const plainKey = ["pass", "word"].join("");
	const plainValue = ["hunter2", "hunter2"].join("");
	check(
		"a non-ciphertext password line in a file that names .sops.yaml is blocked",
		findingsFor(`apiVersion: v1\nkind: Secret\ndata:\n    ${plainKey}: ${plainValue}\n`).length > 0,
	);
	check(
		"double-quoted ciphertext with trailing plaintext is blocked",
		findingsFor(sopsYaml([["password", `"${enc}" ${plainValue}`]])).length > 0,
	);
	check(
		"single-quoted ciphertext with trailing plaintext is blocked",
		findingsFor(sopsYaml([["password", `'${enc}' ${plainValue}`]])).length > 0,
	);
	check(
		"ciphertext with a same-line password comment is blocked",
		findingsFor(sopsYaml([["password", `${enc} # ${plainKey}=${plainValue}`]])).length > 0,
	);
}

console.log("\ncommit secret guard: validation reads the version being committed or pushed");
{
	const enc = "ENC[AES256_GCM,data:abc,iv:def,tag:ghi,type:str]";
	const valid = sopsYaml([["password", enc]]);
	const noMetadata = sopsYaml([["password", enc]], undefined, { omitMetadata: true });

	check(
		"staged ciphertext without metadata is blocked even when the working copy is valid",
		stagedFindings(noMetadata, valid).length > 0,
	);
	check(
		"staged valid ciphertext is allowed even when the working copy lacks metadata",
		stagedFindings(valid, noMetadata).length === 0,
	);
	check(
		"committed ciphertext without metadata is blocked even when the working copy is valid",
		headFindings(noMetadata, valid).length > 0,
	);
	check(
		"committed valid ciphertext is allowed even when the working copy lacks metadata",
		headFindings(valid, noMetadata).length === 0,
	);
}

console.log("\ncommit secret guard: extension loads beside its scanner helper");
{
	const storeDir = mkdtempSync(join(tmpdir(), "commit-guard-store-"));
	const agentDir = mkdtempSync(join(tmpdir(), "commit-guard-agent-"));
	const extDir = join(agentDir, "extensions");
	mkdirSync(extDir, { recursive: true });
	copyFileSync(COMMIT_GUARD, join(storeDir, "pi-secret-guard.ts"));
	copyFileSync(SCANNER, join(storeDir, "pi-secret-guard-scanner.ts"));
	symlinkSync(join(storeDir, "pi-secret-guard.ts"), join(extDir, "pi-secret-guard.ts"));
	try {
		const loaded = await discoverAndLoadExtensions([], process.cwd(), agentDir);
		check("extension loads with zero errors", loaded.errors.length === 0, JSON.stringify(loaded.errors.map((e) => e.error)));
		const ext = loaded.extensions.find((e) => e.path.endsWith("pi-secret-guard.ts"));
		check(
			"extension registers its git tool_call handler",
			(ext?.handlers.get("tool_call")?.length ?? 0) === 1,
			JSON.stringify(loaded.extensions.map((e) => e.path)),
		);
		check(
			"helper is not loaded as a separate extension",
			!loaded.extensions.some((e) => e.path.endsWith("pi-secret-guard-scanner.ts")),
			JSON.stringify(loaded.extensions.map((e) => e.path)),
		);
	} finally {
		rmSync(storeDir, { recursive: true, force: true });
		rmSync(agentDir, { recursive: true, force: true });
	}
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
