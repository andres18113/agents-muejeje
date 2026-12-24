import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { VERSION } from "../src/version.mjs";

export function checkVersions(versions) {
  for (const [file, version] of Object.entries(versions)) {
    if (version !== VERSION) throw new Error(`${file} has version ${version}, expected ${VERSION}`);
  }
}

export function checkReleaseTags(atHead, existing) {
  const expected = "v" + VERSION;
  for (const tag of atHead) {
    if (/^v\d+\.\d+\.\d+$/.test(tag) && tag !== expected) throw new Error("Unexpected release tag at HEAD: " + tag);
  }
  if (existing.includes(expected) && !atHead.includes(expected)) throw new Error(expected + " already identifies another commit");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const plugin = "marketplace/plugins/agents-muejeje/";
  const read = path => readFileSync(join(root, path));
  const json = path => JSON.parse(read(path));
  const lock = json("package-lock.json");
  checkVersions({
    readme: read("README.md").toString().match(/package metadata is\s+`([^`]+)`/i)?.[1],
    handoff: read("handoff.md").toString().match(/^# Agents Muejeje (\S+)/)?.[1],
    package: json("package.json").version, lock: lock.version, "lock root": lock.packages[""].version,
    codex: json(plugin + "plugin.json").version, claude: json(plugin + ".claude-plugin/plugin.json").version
  });
  const tags = (...args) => execFileSync("git", ["tag", ...args], { cwd: root, encoding: "utf8" }).trim().split(/\r?\n/);
  const atHead = tags("--points-at", "HEAD");
  checkReleaseTags(atHead, tags("--list", "v" + VERSION));
  if (atHead.includes("v" + VERSION)) {
    const type = execFileSync("git", ["cat-file", "-t", "refs/tags/v" + VERSION], { cwd: root, encoding: "utf8" });
    if (type.trim() !== "tag") throw new Error("Release tags must be annotated");
  }
  const modules = path => readdirSync(join(root, path), { recursive: true }).filter(f => f.endsWith(".mjs")).sort();
  const source = modules("src");
  const prepared = modules(plugin + "src");
  if (source.length !== prepared.length || source.some((file, i) =>
    file !== prepared[i] || !read(join("src", file)).equals(read(join(plugin, "src", file))))) {
    throw new Error("Plugin source differs from src. Clean the generated plugin src directory and run npm run prepare.");
  }
  for (const dir of ["src", "scripts", "tests"]) {
    for (const file of modules(dir)) execFileSync(process.execPath, ["--check", join(root, dir, file)]);
  }
  console.log(`Verified ${VERSION}, local release tags and ${source.length} packaged modules.`);
}
