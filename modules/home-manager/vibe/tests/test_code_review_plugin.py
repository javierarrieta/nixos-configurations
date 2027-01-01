"""
Tests for the code-review Vibe plugin.

Requires Python 3.11+ for tomllib. On older Python versions,
install tomli: pip install tomli
"""

import json
import subprocess
import sys
import unittest
from pathlib import Path

try:
    import tomllib
except ImportError:
    import tomli as tomllib


VIBE_DIR = Path(__file__).resolve().parents[1]
PLUGIN_DIR = VIBE_DIR / "plugins" / "code-review"
AGENT_DIR = PLUGIN_DIR / "ai.mistral.vibe" / "agents"
HOOK = PLUGIN_DIR / "hooks" / "auto_trigger.py"
SKILL = PLUGIN_DIR / "skills" / "adversarial-review" / "SKILL.md"


class CodeReviewPluginTests(unittest.TestCase):
    def test_agent_definitions_use_vibe_schema(self):
        expected_agents = {
            "blast-radius-reviewer",
            "complexity-reviewer",
            "convention-reviewer",
            "correctness-reviewer",
            "intent-reviewer",
            "refutation-reviewer",
            "security-reviewer",
        }
        paths = sorted(AGENT_DIR.glob("*.toml"))
        self.assertEqual({path.stem for path in paths}, expected_agents)

        for path in paths:
            with self.subTest(agent=path.stem):
                document = tomllib.loads(path.read_text())
                self.assertEqual(document.get("schema_version"), 1)
                self.assertEqual(document.get("agent_type"), "subagent")
                self.assertIsInstance(document.get("display_name"), str)
                self.assertIsInstance(document.get("enabled_tools"), list)
                self.assertIsInstance(document.get("disabled_tools"), list)
                self.assertIn(
                    document["tools"]["bash"]["permission"],
                    {"always", "ask", "never"},
                )

    def test_skill_supports_one_shot_loop_and_untracked_files(self):
        skill = SKILL.read_text()
        self.assertIn("/code-review:adversarial-review", skill)
        self.assertIn("--loop", skill)
        self.assertIn("7 rounds", skill)
        self.assertIn("no issues found", skill.lower())
        self.assertIn("git ls-files --others --exclude-standard", skill)
        self.assertNotIn("Invoke with `/adversarial-review`", skill)

    def test_skill_respects_delegation_limits(self):
        skill = SKILL.read_text()
        self.assertIn("at most two concurrent subagents", skill)
        self.assertIn("at most four living subagents total", skill)

    def test_plugin_binding_and_config_only_installation(self):
        module = (VIBE_DIR / "default.nix").read_text()
        let_end = module.index("\nin\n{")
        self.assertLess(module.index("codeReviewPlugin ="), let_end)

        home_file = module.split("  home.file = {", 1)[1].split(
            "\n  // gitHookFiles;", 1
        )[0]
        self.assertIn('".vibe/plugins/code-review"', home_file)
        self.assertNotIn("lib.optionalAttrs (!configOnly)", home_file)

    def test_hook_emits_vibe_system_message_for_loop_suggestion(self):
        result = self.run_hook("review before commit")
        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertIn(payload.get("decision"), (None, "allow"))
        self.assertIsInstance(payload.get("system_message"), str)
        self.assertIn("/code-review:adversarial-review", payload["system_message"])
        self.assertIn("--loop", payload["system_message"])

    def test_hook_is_silent_for_non_trigger_prompt(self):
        result = self.run_hook("add a small documentation note")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "")

    def run_hook(self, prompt):
        return subprocess.run(
            [sys.executable, str(HOOK)],
            input=json.dumps({"hook_event_name": "pre_agent", "prompt": prompt}),
            text=True,
            capture_output=True,
            check=False,
        )


if __name__ == "__main__":
    unittest.main()
