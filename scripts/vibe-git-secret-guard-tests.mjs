import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Fixture commits must not run hooks from the developer's global Git config.
// Otherwise installing this PR's hooks makes the test setup block its own
// deliberately fake credentials before the behavioral checks can run.
process.env.GIT_CONFIG_GLOBAL = "/dev/null";
process.env.GIT_CONFIG_NOSYSTEM = "1";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HOOK =
	process.env.VIBE_GIT_GUARD ??
	join(REPO, "modules/home-manager/vibe/hooks/git-secret-guard.mjs");
const SCANNER =
	process.env.SCANNER_PATH ??
	join(REPO, "modules/home-manager/pi/extensions/pi-secret-guard-scanner.ts");
const BUN = process.env.BUN ?? "bun";
const temporaryDirectories = [];
const recipient = "age1yfepnl4l5rc5g9a0ap8dvh3a3tkl9wakmycqdnfu2c6jettrkqxqnvvv7m";
const ciphertext = "ENC[AES256_GCM,data:abc,iv:def,tag:ghi,type:str]";
const fakeKey = ["sk-", "A".repeat(20)].join("");
const secretLine = `${["api", "key"].join("_")} = "${fakeKey}"`;

function git(cwd, args) {
	const result = spawnSync("git", args, { cwd, encoding: "utf8" });
	if (result.status !== 0) {
		throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
	}
	return result.stdout.trim();
}

function temporaryDirectory(prefix) {
	const directory = mkdtempSync(join(tmpdir(), prefix));
	temporaryDirectories.push(directory);
	return directory;
}

function initRepo({ sha256 = false } = {}) {
	const root = temporaryDirectory("vibe-git-hook-repo-");
	const args = ["init", "-q", "-b", "main"];
	if (sha256) args.push("--object-format=sha256");
	args.push(root);
	git(process.cwd(), args);
	git(root, ["config", "user.name", "vibe-hook-test"]);
	git(root, ["config", "user.email", "vibe-hook-test@example.invalid"]);
	writeFileSync(join(root, "README"), "base\n");
	git(root, ["add", "README"]);
	git(root, ["commit", "-qm", "base"]);
	return root;
}

function commitFile(root, relativePath, content, message) {
	const path = join(root, relativePath);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, content);
	git(root, ["add", relativePath]);
	git(root, ["commit", "-qm", message]);
	return git(root, ["rev-parse", "HEAD"]);
}

function zeroSha(root) {
	return "0".repeat(git(root, ["rev-parse", "--show-object-format"]) === "sha256" ? 64 : 40);
}

function pushLine(
	localSha,
	remoteSha,
	localRef = "refs/heads/local",
	remoteRef = "refs/heads/remote",
) {
	return `${localRef} ${localSha} ${remoteRef} ${remoteSha}\n`;
}

function runHook(cwd, action, input = "", extraEnv = {}, hookArgs = []) {
	return spawnSync(BUN, [HOOK, action, ...hookArgs], {
		cwd,
		input,
		encoding: "utf8",
		env: { ...process.env, PI_SECRET_SCANNER: SCANNER, ...extraEnv },
	});
}

function assertAllowed(result) {
	assert.equal(
		result.status,
		0,
		`expected the hook to allow the operation\n${result.stderr}\n${result.stdout}`,
	);
}

function assertBlocked(result) {
	assert.notEqual(result.status, 0, "expected the hook to block the operation");
	assert.match(
		`${result.stderr}\n${result.stdout}`,
		/BLOCKED -- secret patterns detected/,
		`expected a secret finding, got:\n${result.stderr}\n${result.stdout}`,
	);
}

function writeSopsConfig(root) {
	writeFileSync(
		join(root, ".sops.yaml"),
		`creation_rules:\n  - path_regex: secrets/.*\\.ya?ml$\n    key_groups:\n      - age:\n        - ${recipient}\n`,
	);
	git(root, ["add", ".sops.yaml"]);
	git(root, ["commit", "-qm", "sops config"]);
	return git(root, ["rev-parse", "HEAD"]);
}

function sopsContent(withMetadata) {
	const lines = [
		"apiVersion: v1",
		"kind: Secret",
		"data:",
		`    ${["pass", "word"].join("")}: ${ciphertext}`,
	];
	if (withMetadata) {
		lines.push(
			"sops:",
			"    age:",
			"        - enc: |",
			"            -----BEGIN AGE ENCRYPTED FILE-----",
			"            ZmFrZQ==",
			"            -----END AGE ENCRYPTED FILE-----",
			`          recipient: ${recipient}`,
			"    mac: ENC[AES256_GCM,data:macdata,iv:ivdata,tag:tagdata,type:str]",
			"    version: 3.13.3",
		);
	}
	return `${lines.join("\n")}\n`;
}

let passed = 0;
let failed = 0;
function check(name, test) {
	try {
		test();
		passed++;
		console.log(`  ok    ${name}`);
	} catch (error) {
		failed++;
		console.error(`  FAIL  ${name}`);
		console.error(`        ${error.message}`);
	}
}

check("pre-push accepts a clean update", () => {
	const root = initRepo();
	const base = git(root, ["rev-parse", "HEAD"]);
	const tip = commitFile(root, "README", "base\nclean\n", "clean update");
	assertAllowed(runHook(root, "pre-push", pushLine(tip, base)));
});

check("pre-push blocks a secret in the pushed tip", () => {
	const root = initRepo();
	const base = git(root, ["rev-parse", "HEAD"]);
	const tip = commitFile(root, "secret.txt", `${secretLine}\n`, "add secret");
	assertBlocked(runHook(root, "pre-push", pushLine(tip, base)));
});

check("pre-push scans an existing branch's intermediate commits", () => {
	const root = initRepo();
	const base = git(root, ["rev-parse", "HEAD"]);
	commitFile(root, "secret.txt", `${secretLine}\n`, "add secret");
	const tip = commitFile(root, "secret.txt", "safe\n", "remove secret");
	assertBlocked(runHook(root, "pre-push", pushLine(tip, base)));
});

check("pre-push scans history when pushing a new ref", () => {
	const root = initRepo();
	commitFile(root, "secret.txt", `${secretLine}\n`, "add secret");
	const tip = commitFile(root, "secret.txt", "safe\n", "remove secret");
	assertBlocked(runHook(root, "pre-push", pushLine(tip, zeroSha(root))));
});

check("pre-push validates SOPS metadata from the pushed commit", () => {
	const root = initRepo();
	const base = writeSopsConfig(root);
	commitFile(root, "secrets/test.yaml", sopsContent(true), "valid main");
	git(root, ["checkout", "-q", "-b", "feature", base]);
	const feature = commitFile(root, "secrets/test.yaml", sopsContent(false), "invalid feature");
	git(root, ["checkout", "-q", "main"]);
	assertBlocked(
		runHook(root, "pre-push", pushLine(feature, base, "refs/heads/feature")),
	);
});

check("pre-push allows a pure rename without rescanning existing lines", () => {
	const root = initRepo();
	commitFile(root, "fixture.txt", `${secretLine}\n`, "add fixture");
	const beforeRename = git(root, ["rev-parse", "HEAD"]);
	git(root, ["mv", "fixture.txt", "renamed.txt"]);
	git(root, ["commit", "-qm", "rename fixture"]);
	const tip = git(root, ["rev-parse", "HEAD"]);
	assertAllowed(runHook(root, "pre-push", pushLine(tip, beforeRename)));
});

check("pre-merge-commit blocks a secret in the staged merge", () => {
	const root = initRepo();
	git(root, ["checkout", "-qb", "feature"]);
	commitFile(root, "secret.txt", `${secretLine}\n`, "add secret");
	git(root, ["checkout", "-q", "main"]);
	git(root, ["merge", "--no-commit", "--no-ff", "feature"]);
	assertBlocked(runHook(root, "pre-merge-commit"));
});

check("pass-through hook forwards arguments and stdin to an existing hook", () => {
	const root = initRepo();
	const marker = join(root, "existing-hook-input");
	const existingHook = join(root, ".git", "hooks", "commit-msg");
	mkdirSync(dirname(existingHook), { recursive: true });
	writeFileSync(
		existingHook,
		"#!/bin/sh\nprintf '%s' \"$1\" > \"$EXISTING_HOOK_MARKER\"\ncat >> \"$EXISTING_HOOK_MARKER\"\n",
	);
	chmodSync(existingHook, 0o755);
	const result = runHook(
		root,
		"commit-msg",
		"hook stdin",
		{ EXISTING_HOOK_MARKER: marker },
		["commit message"],
	);
	assertAllowed(result);
	assert.equal(readFileSync(marker, "utf8"), "commit messagehook stdin");
});

check("pre-push accepts a clean update in a bare repository", () => {
	const source = initRepo();
	const base = git(source, ["rev-parse", "HEAD"]);
	const tip = commitFile(source, "README", "base\nclean\n", "clean update");
	const parent = temporaryDirectory("vibe-git-hook-bare-");
	const bare = join(parent, "repo.git");
	git(parent, ["clone", "-q", "--bare", source, bare]);
	assertAllowed(runHook(bare, "pre-push", pushLine(tip, base)));
});

check("pre-push accepts a clean new ref in a SHA-256 repository", () => {
	const root = initRepo({ sha256: true });
	const tip = commitFile(root, "README", "base\nclean\n", "clean update");
	assertAllowed(runHook(root, "pre-push", pushLine(tip, zeroSha(root))));
});

check("pre-push runs an existing repository hook with the original stdin", () => {
	const root = initRepo();
	const base = git(root, ["rev-parse", "HEAD"]);
	const tip = commitFile(root, "README", "base\nclean\n", "clean update");
	const marker = join(root, "existing-hook-input");
	const existingHook = join(root, ".git", "hooks", "pre-push");
	mkdirSync(dirname(existingHook), { recursive: true });
	writeFileSync(existingHook, "#!/bin/sh\ncat > \"$EXISTING_HOOK_MARKER\"\n");
	chmodSync(existingHook, 0o755);
	const input = pushLine(tip, base);
	const result = runHook(root, "pre-push", input, { EXISTING_HOOK_MARKER: marker });
	assertAllowed(result);
	assert.equal(readFileSync(marker, "utf8"), input);
});

check("pre-push finds existing hooks from a linked worktree", () => {
	const source = initRepo();
	const base = git(source, ["rev-parse", "HEAD"]);
	const tip = commitFile(source, "README", "base\nclean\n", "clean update");
	const parent = temporaryDirectory("vibe-git-hook-worktree-");
	const linked = join(parent, "linked");
	git(source, ["worktree", "add", "-q", "-b", "linked", linked]);
	const marker = join(parent, "existing-hook-input");
	const existingHook = join(source, ".git", "hooks", "pre-push");
	mkdirSync(dirname(existingHook), { recursive: true });
	writeFileSync(existingHook, "#!/bin/sh\ncat > \"$EXISTING_HOOK_MARKER\"\n");
	chmodSync(existingHook, 0o755);
	const input = pushLine(tip, base);
	const result = runHook(linked, "pre-push", input, { EXISTING_HOOK_MARKER: marker });
	assertAllowed(result);
	assert.equal(readFileSync(marker, "utf8"), input);
});

check("Nix hook wrapper forwards Git hook arguments", () => {
	const nix = readFileSync(join(REPO, "modules/home-manager/vibe/default.nix"), "utf8");
	assert.ok(
		nix.includes('exec ${pkgs.bun}/bin/bun "${gitSecretGuard}" ${action} "$@"'),
		"the wrapper must pass the hook's original arguments to the JavaScript dispatcher",
	);
	for (const action of ["pre-merge-commit", "commit-msg", "post-checkout", "proc-receive"]) {
		assert.ok(nix.includes(`"${action}"`), `missing pass-through wrapper for ${action}`);
	}
});

for (const directory of temporaryDirectories) {
	rmSync(directory, { recursive: true, force: true });
}
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
