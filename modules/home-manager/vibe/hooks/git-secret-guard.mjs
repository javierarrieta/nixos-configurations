/*
 * Agent-independent Git secret guard.
 *
 * The scanner is shared with Pi's tested, SOPS-aware implementation. This
 * wrapper deliberately performs only the deterministic regex/file scan: a Git
 * hook must not depend on an agent session, a model, or an API connection.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const scannerPath = process.env.PI_SECRET_SCANNER;
if (!scannerPath) {
	console.error("git-secret-guard: PI_SECRET_SCANNER is not set");
	process.exit(1);
}

const { formatFindings, scanDiffForSecrets, scanFileNames } = await import(scannerPath);

function git(args, input = undefined) {
	return execFileSync("git", args, {
		cwd: process.cwd(),
		encoding: "utf8",
		input,
		maxBuffer: 64 * 1024 * 1024,
		stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
	});
}

function repoRoot() {
	return git(["rev-parse", "--show-toplevel"]).trim();
}

function scan(diff, source) {
	if (!diff.trim()) return;

	const root = repoRoot();
	const options = { root, cwd: root, source };
	const secretFindings = scanDiffForSecrets(diff, options);
	const fileFindings = scanFileNames(diff);

	if (fileFindings.length > 0) {
		console.error("git-secret-guard: suspicious files detected:");
		console.error(formatFindings(fileFindings));
	}

	if (secretFindings.length > 0) {
		console.error("git-secret-guard: BLOCKED -- secret patterns detected:");
		console.error(formatFindings([...secretFindings, ...fileFindings]));
		process.exitCode = 1;
	}
}

function emptyTreeDiff(localSha) {
	// Git's well-known empty-tree object lets a first push include the root
	// commit's contents instead of comparing against a parent that does not exist.
	const emptyTree = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
	return git(["diff", "--no-color", `${emptyTree}..${localSha}`]);
}

function scanPrePush() {
	const input = readFileSync(0, "utf8");
	for (const line of input.split(/\r?\n/).filter(Boolean)) {
		const [, , localSha, remoteSha] = line.trim().split(/\s+/);
		if (!localSha || /^0+$/.test(localSha)) continue; // deleting a ref

		const diff = /^0+$/.test(remoteSha)
			? emptyTreeDiff(localSha)
			: git(["diff", "--no-color", `${remoteSha}..${localSha}`]);
		scan(diff, "head");
		if (process.exitCode) return;
	}
}

try {
	const action = process.argv[2];
	if (action === "pre-commit") {
		scan(git(["diff", "--cached", "--no-color"]), "index");
	} else if (action === "pre-push") {
		scanPrePush();
	} else {
		console.error(`git-secret-guard: unknown hook action: ${action ?? "<missing>"}`);
		process.exitCode = 1;
	}
} catch (error) {
	console.error("git-secret-guard: scanner failed; refusing the Git operation");
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
}
