"""Build an offline Codex marketplace after npm ci, excluding local state and platform binaries."""
import argparse
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

root = Path(__file__).resolve().parents[1]
plugin = root / "marketplace/plugins/agents-muejeje"
manifest = json.loads((plugin / "plugin.json").read_text(encoding="utf8"))
package = json.loads((root / "package.json").read_text(encoding="utf8"))
claude = json.loads((plugin / ".claude-plugin/plugin.json").read_text(encoding="utf8"))
for key in ("name", "version"):
    if not manifest[key] == package[key] == claude[key]:
        raise ValueError(f"Inconsistent {key} in plugin manifests")
files = [root / name for name in ["README.md", "LICENSE", "marketplace/.agents/plugins/marketplace.json"]]
files.extend(root / "docs" / name for name in ["reference.md", "quality.md"])
files.extend(plugin / name for name in ["plugin.json", "mcp.json", "assets/logo.svg", "LICENSE", "NOTICE-tiktoken.txt", ".claude-plugin/plugin.json", "skills/muejeje/SKILL.md"])
for source in (root / "src").rglob("*.mjs"):
    copy = plugin / source.relative_to(root)
    if source.read_bytes() != copy.read_bytes():
        raise SystemExit(f"Rebuild plugin before packaging {source.name}")
    files.append(copy)
files.extend(plugin / "node_modules/js-tiktoken" / path for path in
             ["package.json", "dist/lite.cjs", "dist/ranks/o200k_base.cjs"])
for name in ["@modelcontextprotocol/core", "@modelcontextprotocol/server", "@openai/codex-sdk", "zod", "base64-js"]:
    dependency = root / "node_modules" / name
    if not (dependency / "package.json").exists():
        raise SystemExit(f"Missing {name}. Run npm ci first.")
    files.extend(plugin / f.relative_to(root) for f in dependency.rglob("*") if f.is_file())

for copy in files:
    if copy.is_relative_to(plugin / "node_modules"):
        source = root / copy.relative_to(plugin)
        if source.read_bytes() != copy.read_bytes():
            raise SystemExit(f"Rebuild plugin before packaging {copy.relative_to(plugin)}")

parser = argparse.ArgumentParser()
parser.add_argument("--output-dir", type=Path, default=root / "dist")
destination = parser.parse_args().output_dir / f'{manifest["name"]}-{manifest["version"]}.zip'
destination.parent.mkdir(exist_ok=True)
with ZipFile(destination, "w", ZIP_DEFLATED) as archive:
    for file in sorted(files):
        if file.is_symlink() or not file.resolve().is_relative_to(root):
            raise ValueError(f"Unexpected link at {file}")
        archive.write(file, file.relative_to(root))
with ZipFile(destination) as archive:
    if archive.testzip() is not None:
        raise ValueError("ZIP validation failed")
print(f"{destination.name} ({len(files)} files)")
