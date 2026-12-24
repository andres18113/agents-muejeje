"""Exercise the packaging gate without mutating the prepared checkout."""

import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


class PackagingTests(unittest.TestCase):
    def test_changed_dependency_blocks_archive(self):
        source = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            script = root / "scripts/package-plugin.py"
            script.parent.mkdir()
            shutil.copyfile(source / "scripts/package-plugin.py", script)
            plugin = root / "marketplace/plugins/agents-muejeje"
            (plugin / ".claude-plugin").mkdir(parents=True)
            for file in [root / "package.json", plugin / "plugin.json", plugin / ".claude-plugin/plugin.json"]:
                file.write_text(json.dumps(dict(name="test", version="0.0.0")))
            dependencies = ["@modelcontextprotocol/core", "@modelcontextprotocol/server",
                            "@openai/codex-sdk", "zod", "base64-js"]
            for folder in [root, plugin]:
                for name in dependencies:
                    base = folder / "node_modules" / name
                    base.mkdir(parents=True)
                    (base / "package.json").write_text("{}")
                for file in ["package.json", "dist/lite.cjs", "dist/ranks/o200k_base.cjs"]:
                    path = folder / "node_modules/js-tiktoken" / file
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_text("{}")
            for path in ["README.md", "LICENSE", "marketplace/.agents/plugins/marketplace.json",
                         "docs/quality.md", "docs/reference.md"]:
                (root / path).parent.mkdir(parents=True, exist_ok=True)
                (root / path).touch()
            for path in ["mcp.json", "assets/logo.svg", "LICENSE", "NOTICE-tiktoken.txt", "skills/muejeje/SKILL.md"]:
                (plugin / path).parent.mkdir(parents=True, exist_ok=True)
                (plugin / path).touch()
            subprocess.run([sys.executable, str(script), "--output-dir", str(root / "good")],
                           capture_output=True, check=True)
            (plugin / "node_modules/@openai/codex-sdk/package.json").write_text('{"altered":true}')
            result = subprocess.run([sys.executable, str(script)], capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("Rebuild plugin before packaging", result.stderr)
            self.assertFalse((root / "dist/test-0.0.0.zip").exists())


if __name__ == "__main__":
    unittest.main()
