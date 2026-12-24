import { launch } from "./process.mjs";

async function probe(name, args, cwd, signal) {
  signal.throwIfAborted();
  const proc = launch(name, args, cwd);
  signal.addEventListener("abort", proc.stop, { once: true });
  try {
    proc.stdin.end();
    let text = "";
    for await (const line of proc.lines) {
      if (text.length < 8192) text += line;
    }
    const { code, failure } = await proc.closed;
    if (failure) throw failure;
    signal.throwIfAborted();
    return { code, text };
  } finally {
    signal.removeEventListener("abort", proc.stop);
    proc.stop();
  }
}

export async function diagnose(name, cwd, signal) {
  const check = args => probe(name, args, cwd, signal);
  let version;
  try {
    const info = await check(["--version"]);
    version = info.text.match(/\d+\.\d+\.\d+/)?.[0];
    if (info.code !== 0 || !version) return { provider: name, status: "unknown" };
    const auth = await check(name === "claude" ? ["auth", "status", "--json"] : ["login", "status"]);
    // No credentials, account identifiers or CLI logs cross the MCP boundary.
    const signedIn = name === "claude" ? JSON.parse(auth.text).loggedIn : auth.code === 0;
    const status = signedIn === true ? "signed-in" : signedIn === false ? "check-login" : "unknown";
    return { provider: name, version, status };
  } catch (error) {
    return { provider: name, version, status: signal.aborted ? "timeout" :
      error.message.includes("ENOENT") ? "missing" : "unknown" };
  }
}
