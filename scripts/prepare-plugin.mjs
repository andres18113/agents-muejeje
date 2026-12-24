import { cp, mkdir, readFile } from "node:fs/promises";
import { VERSION } from "../src/version.mjs";

const root = new URL("../", import.meta.url);
const plugin = new URL("marketplace/plugins/agents-muejeje/", root);
const manifest = JSON.parse(await readFile(new URL("plugin.json", plugin)));
if (manifest.version !== VERSION) throw new Error("Plugin version mismatch");
await mkdir(new URL("node_modules/", plugin), { recursive: true });
// The SDK uses the local Codex executable. Never bundle platform-specific CLIs.
for (const name of ["@modelcontextprotocol/server", "@modelcontextprotocol/core", "@openai/codex-sdk", "zod", "base64-js"]) {
  const dir = "node_modules/" + name;
  await cp(new URL(dir, root), new URL(dir, plugin), { recursive: true });
}
await cp(new URL("src/", root), new URL("src/", plugin), { recursive: true });
await cp(new URL("LICENSE", root), new URL("LICENSE", plugin));
// Ship only the tokenizer and vocabulary that the compact reply path uses.
for (const file of ["package.json", "dist/lite.cjs", "dist/ranks/o200k_base.cjs"]) {
  const path = "node_modules/js-tiktoken/" + file;
  await cp(new URL(path, root), new URL(path, plugin));
}
