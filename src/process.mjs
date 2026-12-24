import { delimiter, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { spawn } from "node:child_process";
import { superviseWindowsProvider } from "./supervised-process.mjs";

const localBin = fileURLToPath(new URL("../node_modules/.bin", import.meta.url));

const common = [
  "PATH", "PATHEXT", "SystemRoot", "WINDIR", "COMSPEC", "HOME", "USERPROFILE",
  "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "ProgramData", "ProgramFiles",
  "TMPDIR", "TEMP", "TMP", "LANG", "LC_ALL", "XDG_CONFIG_HOME", "XDG_STATE_HOME",
  "XDG_DATA_HOME", "XDG_CACHE_HOME", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "NODE_EXTRA_CA_CERTS"
];

export function environment(provider) {
  const keys = provider === "claude"
    ? ["CLAUDE_CONFIG_DIR", "ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_BASE_URL"]
    : ["CODEX_HOME", "CODEX_API_KEY", "OPENAI_API_KEY", "OPENAI_BASE_URL"];
  const env = { MUEJEJE_CHILD: "1" };
  for (const name of common.concat(keys)) {
    if (process.env[name]) env[name] = process.env[name];
  }
  // npm puts the SDK dependency's shim ahead of the user's CLI. The
  // platform binary is intentionally absent after npm ci --omit=optional.
  if (env.PATH) env.PATH = env.PATH.split(delimiter).filter(dir => relative(localBin, dir) !== "").join(delimiter);
  return env;
}

const windows = process.platform === "win32";

async function* records(stream) {
  let buffered = "";
  for await (const chunk of stream.setEncoding("utf8")) {
    const lines = (buffered + chunk).split("\n");
    buffered = lines.pop();
    if (buffered.length > 8 * 1024 * 1024) throw new Error("Native event exceeded the size limit");
    yield* lines;
  }
  if (buffered) yield buffered;
}

// One child per discovery request or active turn. Native session storage
// allows us to close the transport between turns.
export function launch(provider, args, cwd) {
  const child = spawn(provider, args, {
    cwd, env: environment(provider), shell: false, windowsHide: true, detached: !windows
  });
  const lines = records(child.stdout);
  child.stderr.resume(); // Never forward debug logs or credentials to the MCP client.
  let failure;
  child.on("error", error => {
    failure = new Error(`Cannot run ${provider} (${error.code}). Check PATH and installation.`);
  });
  child.stdin.on("error", error => {
    failure ??= new Error(`${provider} stdin closed (${error.code})`);
  });
  const stopWindows = windows && superviseWindowsProvider(child, {
    spawnTerminator: (_, args, options) => spawn(join(process.env.SystemRoot, "System32", "taskkill.exe"), args, options)
  });
  let helperClosed;
  let closing = false;
  const closed = new Promise(resolve => child.once("close", (code, signal) => {
    resolve(Promise.resolve(helperClosed).then(() => ({ code, signal, failure })));
  }));
  function stop() {
    if (closing || !child.pid || child.exitCode !== null || child.signalCode !== null) return;
    closing = true;
    if (windows) {
      helperClosed = stopWindows();
    } else {
      try { process.kill(-child.pid, "SIGTERM"); } catch { child.kill(); }
    }
    const timer = setTimeout(() => child.kill("SIGKILL"), 1500);
    closed.then(() => clearTimeout(timer));
  }
  return { pid: child.pid, lines, stdin: child.stdin, closed, stop };
}

export async function readMessages(proc, receive) {
  try {
    for await (const line of proc.lines) {
      if (!line.trim()) continue;
      let message;
      try { message = JSON.parse(line); }
      catch { throw new Error("Invalid JSON from native agent"); }
      receive(message);
    }
    const { failure, code, signal } = await proc.closed;
    if (failure) throw failure;
    if (code !== 0) throw new Error(`Native agent exited (${signal ?? code})`);
  } finally {
    proc.stop();
  }
}
