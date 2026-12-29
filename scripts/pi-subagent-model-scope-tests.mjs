import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

const packageDir = process.env.PI_SUBAGENTS_DIR;
const settingsPath = process.env.PI_SETTINGS_JSON;
assert.ok(packageDir, "PI_SUBAGENTS_DIR must name the pinned pi-subagents package");
assert.ok(settingsPath, "PI_SETTINGS_JSON must name the effective merged Pi settings");

const { parseModelScopeConfig, resolveModelScopesForAgent } = await import(
  pathToFileURL(join(packageDir, "src/runs/shared/model-scope.js")).href
);
const { resolveSubagentModelOverride } = await import(
  pathToFileURL(join(packageDir, "src/runs/shared/model-resolution.js")).href
);

const settings = JSON.parse(readFileSync(settingsPath, "utf8"));
const scopeConfig = parseModelScopeConfig(settings.subagents?.modelScope, {
  filePath: settingsPath,
});
const parent = { provider: "llm01-halogen", id: "halogen-current" };
const models = [
  { provider: parent.provider, id: parent.id, fullId: "llm01-halogen/halogen-current" },
  { provider: "opencode-go", id: "qwen3.8-max", fullId: "opencode-go/qwen3.8-max" },
];
const scopesFor = (agent, parentModel) =>
  resolveModelScopesForAgent(scopeConfig, agent, parentModel, []);
const resolve = (
  requested,
  agent = "reviewer",
  parentModel = parent,
  source = requested === undefined ? "inherited" : "explicit",
) =>
  resolveSubagentModelOverride(requested, parentModel, models, parentModel?.provider, {
    scope: scopesFor(agent, parentModel),
    source,
  });

test("rendered settings declare the reviewer-only scope", () => {
  assert.deepEqual(scopeConfig, {
    enforce: true,
    strict: true,
    agents: { reviewer: { allow: ["inherit"] } },
  });
});

test("reviewer inherits the current parent model", () => {
  assert.equal(resolve(undefined), "llm01-halogen/halogen-current");
});

test("reviewer rejects an explicit unapproved model", () => {
  assert.throws(
    () => resolve("opencode-go/qwen3.8-max"),
    /outside the configured subagent model scope/,
  );
});

test("strict scope rejects an inherited out-of-scope model", () => {
  assert.throws(
    () => resolve("opencode-go/qwen3.8-max", "reviewer", parent, "inherited"),
    /outside the configured subagent model scope/,
  );
});

test("other agents keep their existing model behavior", () => {
  assert.equal(
    resolve("opencode-go/qwen3.8-max", "worker"),
    "opencode-go/qwen3.8-max",
  );
});

test("reviewer fails closed without a parent model", () => {
  assert.throws(
    () => resolve(undefined, "reviewer", null, "inherited"),
    /requires a current parent session model/,
  );
});

test("inherit follows the parent rather than pinning a local model", () => {
  const remote = { provider: "opencode-go", id: "qwen3.8-max" };
  assert.equal(
    resolve(undefined, "reviewer", remote, "inherited"),
    "opencode-go/qwen3.8-max",
  );
});
