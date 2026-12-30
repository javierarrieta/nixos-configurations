/*
 * Agent-independent Git secret guard.
 *
 * The scanner is shared with Pi's tested, SOPS-aware implementation. This
 * wrapper deliberately performs only the deterministic regex/file scan: a Git
 * hook must not depend on an agent session, a model, or an API connection.
 *
 * Only the actions below are scanned. The Nix module installs a pass-through
 * chain wrapper for every other Git hook name, because core.hooksPath
 * replaces the repository's own .git/hooks entirely -- without those, every
 * other repository hook (commit-msg, post-checkout, ...) would silently stop
 * running on the hosts where this is installed.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";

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
	try {
		return git(["rev-parse", "--show-toplevel"]).trim();
	} catch {
		return git(["rev-parse", "--absolute-git-dir"]).trim();
	}
}

function scan(diff, source, commit = undefined) {
	if (!diff.trim()) return;

	const root = repoRoot();
	const options = { root, cwd: root, source, commit };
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

function commitDiff(commit) {
	// -M: without rename detection a pure rename is rendered as a delete plus a
	// full re-add, which rescans the file's existing lines as new and blocks
	// pushes that only moved a file. Renamed files with added lines are still
	// scanned.
	return git(["diff-tree", "-M", "--root", "-m", "--no-commit-id", "--no-color", "-p", commit]);
}

function commitsForPush(localSha, remoteSha) {
	const args = /^0+$/.test(remoteSha)
		? ["rev-list", localSha, "--not", "--remotes"]
		: ["rev-list", localSha, `^${remoteSha}`];
	return git(args).split(/\r?\n/).filter(Boolean);
}

function scanPrePush(input) {
	for (const line of input.split(/\r?\n/).filter(Boolean)) {
		const [, localSha, , remoteSha] = line.trim().split(/\s+/);
		if (!localSha || /^0+$/.test(localSha)) continue; // deleting a ref

		for (const commit of commitsForPush(localSha, remoteSha)) {
			scan(commitDiff(commit), "head", commit);
			if (process.exitCode) return;
		}
	}
}

function runExistingHook(action, input) {
	if (process.env.VIBE_GIT_SECRET_GUARD_CHAIN === "1") return;

	const commonDir = git(["rev-parse", "--path-format=absolute", "--git-common-dir"]).trim();
	const hookPath = resolve(commonDir, "hooks", action);
	if (!existsSync(hookPath)) return;
	const stat = statSync(hookPath);
	if (!stat.isFile() || (stat.mode & 0o111) === 0) return;
	if (realpathSync(hookPath) === realpathSync(process.argv[1])) return;

	const result = spawnSync(hookPath, process.argv.slice(3), {
		cwd: process.cwd(),
		input,
		env: { ...process.env, VIBE_GIT_SECRET_GUARD_CHAIN: "1" },
		stdio: input === undefined ? "inherit" : ["pipe", "inherit", "inherit"],
	});
	if (result.error) throw result.error;
	if (result.status !== 0) process.exitCode = result.status ?? 1;
}

const action = process.argv[2];
let input;
try {
	if (action === "pre-commit" || action === "pre-merge-commit") {
		// pre-merge-commit fires after `git merge` has staged the merge result,
		// with HEAD still at the pre-merge commit, so the staged diff is exactly
		// what the merge commit would contain.
		scan(git(["diff", "--cached", "--no-color"]), "index");
	} else if (action === "pre-push") {
		input = readFileSync(0, "utf8");
		scanPrePush(input);
	} else if (!action) {
		console.error("git-secret-guard: missing hook action");
		process.exitCode = 1;
	}
	// Every other action is a pass-through wrapper. It must still invoke the
	// repository's original hook; scanning is only for the actions above.
} catch (error) {
	console.error("git-secret-guard: scanner failed; refusing the Git operation");
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
}

if (!process.exitCode) {
	try {
		runExistingHook(action, input);
	} catch (error) {
		console.error("git-secret-guard: could not run the existing hook; refusing the Git operation");
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	}
}
