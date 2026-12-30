/**
 * Secret scanning engine — patterns, scanning functions, and git command detection.
 * Separated from the extension entry point for testability.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createHash } from "node:crypto";

// ============================================================================
// Types
// ============================================================================

export interface SecretPattern {
	name: string;
	pattern: RegExp;
}

export interface Finding {
	type: "secret" | "suspicious-file";
	name: string;
	file?: string;
	line?: number;
	snippet?: string;
}

export interface ReviewState {
	diffHash: string;
	timestamp: number;
}

// ============================================================================
// Secret Patterns — ordered by specificity (most specific first)
// ============================================================================

export const SECRET_PATTERNS: SecretPattern[] = [
	// ── Cloud Providers ──────────────────────────────────────────────────────
	{ name: "AWS Access Key ID", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
	{
		name: "AWS Secret Access Key",
		pattern: /(?:aws_secret_access_key|aws_secret)\s*[=:]\s*['"]?[A-Za-z0-9/+=]{40}['"]?/i,
	},
	{
		name: "Azure Connection String",
		pattern: /DefaultEndpointsProtocol=https;AccountName=[^;]+;AccountKey=[^;]+/i,
	},
	{ name: "Azure Storage Account Key", pattern: /AccountKey=[A-Za-z0-9+/=]{44,}/i },
	{
		name: "Google Cloud Service Account Key",
		pattern: /"private_key"\s*:\s*"-----BEGIN/,
	},

	// ── API Keys (provider-specific) ─────────────────────────────────────────
	{ name: "Google API Key", pattern: /\bAIza[0-9A-Za-z\-_]{35}\b/ },
	{ name: "OpenAI API Key", pattern: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_\-]{20,}\b/ },
	{ name: "Anthropic API Key", pattern: /\bsk-ant-[A-Za-z0-9\-_]{20,}\b/ },
	{ name: "Stripe Secret Key", pattern: /\bsk_(live|test)_[0-9a-zA-Z]{24,}\b/ },
	{ name: "Stripe Publishable Key", pattern: /\bpk_(live|test)_[0-9a-zA-Z]{24,}\b/ },
	{
		name: "SendGrid API Key",
		pattern: /\bSG\.[0-9A-Za-z\-_]{22}\.[0-9A-Za-z\-_]{43}\b/,
	},
	{ name: "Twilio API Key", pattern: /\bSK[0-9a-fA-F]{32}\b/ },
	{ name: "Slack Token", pattern: /\bxox[baprs]-[0-9a-zA-Z\-]{10,}\b/ },
	{
		name: "Discord Bot Token",
		pattern: /\b[MN][A-Za-z\d]{23,}\.[\w-]{6}\.[\w-]{27,}\b/,
	},
	{ name: "Mailgun API Key", pattern: /\bkey-[0-9a-zA-Z]{32}\b/ },

	// ── Version Control Tokens ───────────────────────────────────────────────
	{ name: "GitHub Personal Access Token", pattern: /\bghp_[A-Za-z0-9_]{36,}\b/ },
	{ name: "GitHub OAuth Token", pattern: /\bgho_[A-Za-z0-9_]{36,}\b/ },
	{ name: "GitHub App Token", pattern: /\b(ghu|ghs)_[A-Za-z0-9_]{36,}\b/ },
	{
		name: "GitHub Fine-grained Token",
		pattern: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/,
	},
	{ name: "GitLab Token", pattern: /\bglpat-[0-9A-Za-z\-_]{20,}\b/ },
	{ name: "Bitbucket App Password", pattern: /\bATBB[A-Za-z0-9]{32,}\b/ },

	// ── Private Keys ─────────────────────────────────────────────────────────
	{
		name: "Private Key",
		pattern:
			/-----BEGIN\s+(RSA\s+|EC\s+|DSA\s+|OPENSSH\s+|PGP\s+)?PRIVATE KEY(\s+BLOCK)?-----/,
	},

	// ── JWT ──────────────────────────────────────────────────────────────────
	{
		name: "JWT Token",
		pattern: /\beyJ[A-Za-z0-9\-_]{10,}\.eyJ[A-Za-z0-9\-_]{10,}\.[A-Za-z0-9\-_.+/=]{10,}\b/,
	},

	// ── Credentials in URLs (specific before generic) ────────────────────────
	{
		name: "Database URL with Credentials",
		pattern: /(?:mongodb|postgres|postgresql|mysql|redis|amqp):\/\/[^:]+:[^@]+@/i,
	},
	{ name: "Credentials in URL", pattern: /[a-zA-Z]+:\/\/[^:\/\s]+:[^@\/\s]{3,}@[^\s]+/ },

	// ── Generic Patterns (broader, checked last) ─────────────────────────────
	{
		name: "Generic API Key Assignment",
		pattern: /(?:api[_-]?key|apikey)\s*[=:]\s*['"]?[A-Za-z0-9\-_./+=]{20,}['"]?/i,
	},
	{
		name: "Generic Secret Assignment",
		pattern:
			/(?:secret[_-]?key|client[_-]?secret|app[_-]?secret)\s*[=:]\s*['"]?[A-Za-z0-9\-_./+=]{20,}['"]?/i,
	},
	{
		name: "Generic Password Assignment",
		pattern: /(?:password|passwd|pwd)\s*[=:]\s*['"]?[^\s'"]{8,}['"]?/i,
	},
	{
		name: "Generic Token Assignment",
		pattern:
			/(?:auth[_-]?token|access[_-]?token|refresh[_-]?token|bearer)\s*[=:]\s*['"]?[A-Za-z0-9\-_./+=]{20,}['"]?/i,
	},
];

// ============================================================================
// Suspicious File Patterns
// ============================================================================

export const SUSPICIOUS_FILE_PATTERNS: { name: string; pattern: RegExp }[] = [
	{ name: ".env file", pattern: /(?:^|\/)\.env$/ },
	{ name: ".env variant", pattern: /(?:^|\/)\.env\.[a-zA-Z.]+$/ },
	{ name: "PEM certificate/key", pattern: /\.pem$/ },
	{ name: "Private key file", pattern: /\.key$/ },
	{ name: "PKCS#12 keystore", pattern: /\.p12$/ },
	{ name: "PFX certificate", pattern: /\.pfx$/ },
	{ name: "Java keystore", pattern: /\.jks$/ },
	{ name: "SSH private key", pattern: /(?:^|\/)id_(rsa|ed25519|ecdsa|dsa)$/ },
	{ name: "Keystore file", pattern: /\.keystore$/ },
	{ name: "Credentials JSON", pattern: /(?:^|\/)credentials\.json$/ },
	{
		name: "Service account key",
		pattern: /(?:^|\/)service[_-]?account.*\.json$/i,
	},
	{ name: "Secrets file", pattern: /(?:^|\/)secrets?\.(json|ya?ml|toml)$/i },
	{ name: "htpasswd file", pattern: /(?:^|\/)\.htpasswd$/ },
	{ name: "netrc file", pattern: /(?:^|\/)\.netrc$/ },
];

// ============================================================================
// Git Command Detection
// ============================================================================

const ENV_PREFIX_RE = "(?:[A-Za-z_][A-Za-z0-9_]*=(?:[^\\s'\";|&]+|'[^']*'|\"[^\"]*\")\\s+)*";
const SHELL_WRAPPER_RE = "(?:bash|sh|zsh|fish|dash|ash|csh|tcsh)\\s+-(?:c|e)\\s+";
const GIT_COMMIT_SEGMENT_RE = new RegExp(`^\\s*${ENV_PREFIX_RE}(?:${SHELL_WRAPPER_RE})?git\\s+.*\\bcommit\\b`);
const GIT_PUSH_SEGMENT_RE = new RegExp(`^\\s*${ENV_PREFIX_RE}(?:${SHELL_WRAPPER_RE})?git\\s+.*\\bpush\\b`);
const GIT_COMMIT_ALL_SEGMENT_RE = new RegExp(
	`^\\s*${ENV_PREFIX_RE}(?:${SHELL_WRAPPER_RE})?git\\s+.*\\bcommit\\b.*(?:-a\\b|--all\\b|-[a-zA-Z]*a[a-zA-Z]*\\b)`,
);
const GIT_ADD_SEGMENT_RE = new RegExp(`^\\s*${ENV_PREFIX_RE}(?:${SHELL_WRAPPER_RE})?git\\s+add\\b`);

function splitShellSegments(command: string): string[] {
	return command
		.split(/(?:&&|\|\||;|\n)/)
		.map((segment) => segment.trim())
		.filter(Boolean);
}

/**
 * Extract files that would be added by git add commands in the command line.
 * Handles patterns like: git add .env, git add ., git add src/*.ts, etc.
 */
export function extractGitAddFiles(command: string): string[] {
	const segments = splitShellSegments(command);
	const files: string[] = [];

	for (const segment of segments) {
		// Check if this segment is a git add command
		if (!GIT_ADD_SEGMENT_RE.test(segment)) continue;

		// Extract the inner command if wrapped in shell
		const innerSegment = extractGitFromShellWrapper(segment);

		// Parse the git add command to extract file arguments
		// Match: git add <options> <files...>
		const addMatch = innerSegment.match(/git\s+add\s+(.+)/);
		if (!addMatch) continue;

		const addArgs = addMatch[1];
		// Skip if -u (update) or -A/--all flags are used (we'll use diff instead)
		if (/\s-[uA]|\s--all|\s--update\b/.test(addArgs)) continue;

		// Extract file patterns (everything that's not a flag)
		const filePatternMatch = addArgs.match(/(?:^|\s)([^-\s][^\s]*)/g);
		if (filePatternMatch) {
			for (const pattern of filePatternMatch) {
				const trimmed = pattern.trim();
				// Skip flag values and options
				if (trimmed.startsWith("-")) continue;
				files.push(trimmed);
			}
		}
	}

	return files;
}

/**
 * Extract git command from shell-wrapped commands like `bash -c "git commit ..."`
 */
function extractGitFromShellWrapper(segment: string): string {
	// Match patterns like:
	// - bash -c "git commit ..."
	// - sh -c 'git push ...'
	// - bash -e "git commit -m 'msg'"
	const wrapperMatch = segment.match(/^(?:\S+\s+)+-\s*c\s+['"](.+?)['"]\s*$/);
	if (wrapperMatch) {
		return wrapperMatch[1];
	}
	return segment;
}

export function detectGitAction(command: string): "commit" | "push" | null {
	for (const segment of splitShellSegments(command)) {
		// First try the direct regex match
		if (GIT_COMMIT_SEGMENT_RE.test(segment)) return "commit";
		if (GIT_PUSH_SEGMENT_RE.test(segment)) return "push";

		// Then try extracting git command from shell wrappers
		const extractedSegment = extractGitFromShellWrapper(segment);
		if (extractedSegment !== segment) {
			// Check the extracted command
			if (GIT_COMMIT_SEGMENT_RE.test(extractedSegment)) return "commit";
			if (GIT_PUSH_SEGMENT_RE.test(extractedSegment)) return "push";
		}
	}
	return null;
}

export function isCommitAll(command: string): boolean {
	return splitShellSegments(command).some((segment) => {
		// Direct check
		if (GIT_COMMIT_ALL_SEGMENT_RE.test(segment)) return true;

		// Check shell-wrapped commands
		const extracted = extractGitFromShellWrapper(segment);
		if (extracted !== segment && GIT_COMMIT_ALL_SEGMENT_RE.test(extracted)) return true;

		return false;
	});
}

// ============================================================================
// Scanning
// ============================================================================

export function hashDiff(diff: string): string {
	return createHash("sha256").update(diff).digest("hex");
}

// ============================================================================
// SOPS awareness
// ============================================================================

/**
 * A SOPS-encrypted YAML/JSON scalar. The guard must keep blocking plaintext
 * values, private keys, and files whose SOPS metadata does not validate -- this
 * only exempts a finding whose matched line assigns exactly one ciphertext.
 */
const SOPS_ENC_RE = /^ENC\[AES256_GCM,[^\]]+\]$/;
const SOPS_MAC_PREFIX = "ENC[AES256_GCM,";

export interface ScanOptions {
	/** Repository root, used to resolve diff paths and find `.sops.yaml`. */
	root?: string;
	/** Command working directory, a fallback for paths passed to `git add`. */
	cwd?: string;
	/**
	 * Which version of the repository the SOPS validation must read. Commit
	 * uses the staged index for ordinary commits and the working tree for
	 * `commit -a` or a not-yet-run `git add`; push uses HEAD unless `commit`
	 * identifies the tree being pushed.
	 */
	source?: "working" | "index" | "head";
	/** Read this commit's tree instead of HEAD for SOPS validation. */
	commit?: string;
}

interface SopsFileMetadata {
	valid: boolean;
	recipients: string[];
}

interface SopsCreationRule {
	pathRegex?: string;
	ageRecipients: string[];
}

function stripYamlComment(line: string): string {
	let quote: string | undefined;
	for (let i = 0; i < line.length; i++) {
		const c = line[i];
		if (quote) {
			if (c === "\\" && quote === '"') {
				i++;
				continue;
			}
			if (c === quote) quote = undefined;
			continue;
		}
		if (c === '"' || c === "'") {
			quote = c;
		} else if (c === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
			return line.slice(0, i);
		}
	}
	return line;
}

function unquoteYaml(value: string): string {
	const v = value.trim();
	if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
		return v.slice(1, -1);
	}
	return v;
}

function parseSopsConfig(text: string): SopsCreationRule[] {
	const lines = text.split(/\r?\n/);
	const rules: SopsCreationRule[] = [];
	let inRules = false;
	let rulesIndent = -1;
	let ruleIndent = -1;
	let current: SopsCreationRule | undefined;

	for (const raw of lines) {
		const line = stripYamlComment(raw);
		if (!line.trim()) continue;
		const indent = line.length - line.trimStart().length;
		const trimmed = line.trim();

		if (!inRules) {
			if (/^creation_rules\s*:\s*$/.test(trimmed) && indent === 0) {
				inRules = true;
				rulesIndent = indent;
			}
			continue;
		}

		if (indent <= rulesIndent && !trimmed.startsWith("-")) {
			inRules = false;
			current = undefined;
			continue;
		}

		if (trimmed.startsWith("-")) {
			if (ruleIndent === -1 || indent === ruleIndent) {
				ruleIndent = indent;
				current = { ageRecipients: [] };
				rules.push(current);
			} else if (indent < ruleIndent) {
				continue;
			}
		}

		if (!current) continue;

		const pathRegex = trimmed.match(/^(?:-\s+)?path_regex\s*:\s*(.+)$/);
		if (pathRegex) {
			current.pathRegex = unquoteYaml(pathRegex[1]);
		}

		// Recipients can sit directly under a creation rule or under
		// key_groups[].age[]. Collect every age recipient token in the rule;
		// inline lists are handled by splitting on commas/brackets.
		for (const m of trimmed.matchAll(/(age1[0-9a-z]+)/g)) {
			if (!current.ageRecipients.includes(m[1])) current.ageRecipients.push(m[1]);
		}
	}

	return rules;
}

function parseSopsMetadata(content: string): SopsFileMetadata {
	// YAML is what this repo encrypts; JSON is accepted because SOPS supports it
	// and the metadata shape is the same.
	const trimmed = content.trimStart();
	if (trimmed.startsWith("{")) {
		try {
			const parsed = JSON.parse(content) as { sops?: Record<string, unknown> };
			const sops = parsed?.sops;
			if (!sops || typeof sops !== "object") return { valid: false, recipients: [] };
			const mac = sops.mac;
			const age = sops.age;
			const recipients = Array.isArray(age)
				? age
						.map((entry) => (entry && typeof entry === "object" ? (entry as { recipient?: unknown }).recipient : undefined))
						.filter((r): r is string => typeof r === "string")
				: [];
			const valid = typeof mac === "string" && mac.startsWith(SOPS_MAC_PREFIX) && recipients.length > 0 && "version" in sops;
			return { valid, recipients };
		} catch {
			return { valid: false, recipients: [] };
		}
	}

	const lines = content.split(/\r?\n/);
	const sopsStart = lines.findIndex((line) => /^sops\s*:\s*$/.test(stripYamlComment(line)));
	if (sopsStart < 0) return { valid: false, recipients: [] };

	const sopsLines: string[] = [];
	for (let i = sopsStart + 1; i < lines.length; i++) {
		const raw = lines[i];
		const line = stripYamlComment(raw);
		if (line.trim() && !/^\s/.test(line)) break;
		sopsLines.push(line);
	}

	const recipients: string[] = [];
	let hasMac = false;
	let hasVersion = false;
	let hasEnc = false;
	for (const line of sopsLines) {
		const trimmedLine = line.trim();
		if (/^mac\s*:/.test(trimmedLine)) {
			const value = unquoteYaml(trimmedLine.replace(/^mac\s*:\s*/, ""));
			hasMac = value.startsWith(SOPS_MAC_PREFIX);
		}
		if (/^version\s*:/.test(trimmedLine)) hasVersion = true;
		if (/^(?:-\s*)?["']?enc["']?\s*:/.test(trimmedLine)) hasEnc = true;
		const recipient = trimmedLine.match(/^(?:-\s*)?recipient\s*:\s*(.+)$/);
		if (recipient) {
			const value = unquoteYaml(recipient[1]);
			if (/^age1[0-9a-z]+$/.test(value) && !recipients.includes(value)) recipients.push(value);
		}
	}

	return { valid: hasMac && hasVersion && hasEnc && recipients.length > 0, recipients };
}

function isWithinRoot(root: string, absPath: string): boolean {
	const rel = relative(root, absPath);
	return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** Read a file from the same version of the repo the diff comes from. */
function readSourceFile(absPath: string, options: ScanOptions): string | undefined {
	const source = options.source ?? "working";
	if (source === "working") {
		try {
			if (existsSync(absPath) && statSync(absPath).isFile()) return readFileSync(absPath, "utf8");
		} catch {
			// Fall through -- validation fails closed on an unreadable file.
		}
		return undefined;
	}
	if (!options.root) return undefined;
	const root = resolve(options.root);
	if (!isWithinRoot(root, absPath)) return undefined;
	const rel = relative(root, absPath).split(sep).join("/");
	const spec = options.commit
		? `${options.commit}:${rel}`
		: source === "index"
			? `:${rel}`
			: `HEAD:${rel}`;
	try {
		return execFileSync("git", ["show", spec], {
			cwd: root,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
			maxBuffer: 16 * 1024 * 1024,
		});
	} catch {
		return undefined;
	}
}

function findSopsConfigFile(startDir: string, options: ScanOptions): string | undefined {
	const stopDir = options.root ? resolve(options.root) : undefined;
	let dir = resolve(startDir);
	for (;;) {
		const candidate = join(dir, ".sops.yaml");
		if (readSourceFile(candidate, options) !== undefined) return candidate;
		if (stopDir && dir === stopDir) return undefined;
		const parent = dirname(dir);
		if (parent === dir) return undefined;
		dir = parent;
	}
}

function expectedAgeRecipientsForFile(absFile: string, options: ScanOptions): string[] | undefined {
	const configFile = findSopsConfigFile(dirname(absFile), options);
	if (!configFile) return undefined;
	const configText = readSourceFile(configFile, options);
	if (configText === undefined) return undefined;
	let rules: SopsCreationRule[];
	try {
		rules = parseSopsConfig(configText);
	} catch {
		return undefined;
	}
	const configDir = dirname(configFile);
	const rel = relative(configDir, absFile).split(sep).join("/");
	for (const rule of rules) {
		if (rule.pathRegex !== undefined) {
			try {
				if (!new RegExp(rule.pathRegex).test(rel)) continue;
			} catch {
				continue;
			}
		}
		return rule.ageRecipients;
	}
	return undefined;
}

function sameRecipientSet(a: string[], b: string[]): boolean {
	const left = new Set(a);
	const right = new Set(b);
	if (left.size !== right.size) return false;
	for (const item of left) if (!right.has(item)) return false;
	return true;
}

function candidateFilePaths(file: string, options: ScanOptions): string[] {
	const paths: string[] = [];
	const add = (p: string) => {
		if (!paths.includes(p)) paths.push(p);
	};
	if (isAbsolute(file)) add(file);
	if (options.root) add(resolve(options.root, file));
	if (options.cwd) add(resolve(options.cwd, file));
	add(resolve(process.cwd(), file));
	return paths;
}

/**
 * Validate that the diff's file is a real SOPS-encrypted file whose age
 * recipients match the first applicable `.sops.yaml` creation rule. Returns the
 * absolute file path and content used, so the caller can reuse them.
 */
export function validateSopsFileForDiff(
	file: string | undefined,
	workingContent: string | undefined,
	options: ScanOptions = {},
): boolean {
	if (!file) return false;
	const paths = candidateFilePaths(file, options);
	let content: string | undefined;
	let absFile: string | undefined;
	for (const p of paths) {
		const candidate = readSourceFile(p, options);
		if (candidate !== undefined) {
			content = candidate;
			absFile = p;
			break;
		}
	}
	if (content === undefined && (options.source ?? "working") === "working") {
		content = workingContent;
		absFile = paths[0];
	}
	if (content === undefined) return false;
	absFile ??= paths[0];
	if (!absFile) return false;

	const metadata = parseSopsMetadata(content);
	if (!metadata.valid) return false;
	const expected = expectedAgeRecipientsForFile(absFile, options);
	if (!expected || expected.length === 0) return false;
	return sameRecipientSet(metadata.recipients, expected);
}

function isSopsEncryptedValue(rawValue: string): boolean {
	const value = rawValue.trim();
	if (!value) return false;
	let inner: string;
	let rest = "";
	if (value.startsWith('"')) {
		const match = value.match(/^"((?:[^"\\]|\\.)*)"([\s\S]*)$/);
		if (!match) return false;
		inner = match[1];
		rest = match[2];
	} else if (value.startsWith("'")) {
		const match = value.match(/^'([^']*)'([\s\S]*)$/);
		if (!match) return false;
		inner = match[1];
		rest = match[2];
	} else {
		inner = value.replace(/,$/, "").trim();
	}
	return SOPS_ENC_RE.test(inner) && /^\s*,?\s*$/.test(rest);
}

/**
 * True when a matched line is a key assignment whose entire value is a single
 * SOPS ciphertext. A line with a plaintext value, or with ciphertext plus a
 * second plaintext value, does not qualify.
 */
export function isSopsEncryptedAssignment(line: string): boolean {
	const trimmed = line.trim().replace(/^-\s+/, "");
	const assignment = trimmed.match(/^(?:"[^"]+"|'[^']+'|[A-Za-z_][A-Za-z0-9_.-]*)\s*[:=]\s*(.*)$/);
	if (!assignment) return false;
	return isSopsEncryptedValue(assignment[1]);
}

/** Reconstruct full contents for a new-file diff when the file is not on disk. */
function addedFileContents(diff: string): Map<string, string> {
	const contents = new Map<string, string>();
	const lines = diff.split("\n");
	let currentFile: string | undefined;
	let isNewFile = false;
	let collected: string[] = [];

	const flush = () => {
		if (currentFile && isNewFile && collected.length > 0) contents.set(currentFile, collected.join("\n") + "\n");
	};

	for (const line of lines) {
		if (line.startsWith("--- /dev/null")) {
			isNewFile = true;
			continue;
		}
		if (line.startsWith("+++ b/")) {
			flush();
			currentFile = line.slice(6);
			collected = [];
			continue;
		}
		if (line.startsWith("diff --git ")) {
			flush();
			currentFile = undefined;
			isNewFile = false;
			collected = [];
			continue;
		}
		if (line.startsWith("+") && !line.startsWith("+++") && currentFile && isNewFile) {
			collected.push(line.slice(1));
		}
	}
	flush();
	return contents;
}

/**
 * Scan a git diff for secret patterns. Only checks added lines (starting with +).
 *
 * Findings whose value is SOPS ciphertext are suppressed only when the file
 * itself validates as a SOPS file with age recipients matching `.sops.yaml`.
 * Any validation failure leaves the finding in place as a hard block.
 */
export function scanDiffForSecrets(diff: string, options: ScanOptions = {}): Finding[] {
	const findings: Finding[] = [];
	const lines = diff.split("\n");
	const newFileContents = addedFileContents(diff);
	const sopsValidation = new Map<string, boolean>();
	const isValidSopsSource = (file: string | undefined): boolean => {
		if (!file) return false;
		if (file.startsWith("./")) file = file.slice(2);
		const cached = sopsValidation.get(file);
		if (cached !== undefined) return cached;
		const valid = validateSopsFileForDiff(file, newFileContents.get(file), options);
		sopsValidation.set(file, valid);
		return valid;
	};
	let currentFile: string | undefined;

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];

		// Track current file from diff headers
		if (line.startsWith("+++ b/")) {
			currentFile = line.slice(6);
			continue;
		}

		// Only scan added lines (not diff headers)
		if (!line.startsWith("+") || line.startsWith("+++")) continue;

		const addedContent = line.slice(1); // Remove leading +

		for (const { name, pattern } of SECRET_PATTERNS) {
			if (pattern.test(addedContent)) {
				if (isSopsEncryptedAssignment(addedContent) && isValidSopsSource(currentFile)) {
					break;
				}
				// Mask the matched secret in the snippet
				const masked = addedContent.replace(pattern, `███ ${name} ███`);
				findings.push({
					type: "secret",
					name,
					file: currentFile,
					line: i + 1,
					snippet: masked.trim().slice(0, 120),
				});
				break; // One finding per line is enough
			}
		}
	}

	return findings;
}

/**
 * Check file names in the diff for suspicious patterns (e.g., .env, .pem, id_rsa).
 */
export function scanFileNames(diff: string): Finding[] {
	const findings: Finding[] = [];
	const lines = diff.split("\n");

	for (const line of lines) {
		if (!line.startsWith("+++ b/")) continue;
		const filePath = line.slice(6);

		for (const { name, pattern } of SUSPICIOUS_FILE_PATTERNS) {
			if (pattern.test(filePath)) {
				findings.push({
					type: "suspicious-file",
					name,
					file: filePath,
				});
				break;
			}
		}
	}

	return findings;
}

/**
 * Format findings into a readable string for the block reason.
 */
export function formatFindings(findings: Finding[]): string {
	const secretFindings = findings.filter((f) => f.type === "secret");
	const fileFindings = findings.filter((f) => f.type === "suspicious-file");

	const parts: string[] = [];

	if (secretFindings.length > 0) {
		parts.push("Secret patterns detected:");
		for (const f of secretFindings) {
			parts.push(`  🔴 [${f.name}] in ${f.file || "unknown"}`);
			if (f.snippet) parts.push(`     ${f.snippet}`);
		}
	}

	if (fileFindings.length > 0) {
		parts.push("Suspicious files detected:");
		for (const f of fileFindings) {
			parts.push(`  🟡 [${f.name}] ${f.file}`);
		}
	}

	return parts.join("\n");
}
