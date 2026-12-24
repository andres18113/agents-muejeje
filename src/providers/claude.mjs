import { usage } from "../usage.mjs";
import { randomUUID } from "node:crypto";
import { launch, readMessages } from "../process.mjs";

export async function inspectClaude(cwd, signal) {
  const proc = launch("claude", ["--version"], cwd);
  const stop = proc.stop;
  signal.addEventListener("abort", stop, { once: true });
  try {
    let version = "";
    for await (const line of proc.lines) version += line;
    const { code, failure } = await proc.closed;
    if (failure) throw failure;
    if (code !== 0 || !version) throw new Error("claude --version failed");
    return {
      version, model: "Optional alias or model ID. Claude validates model and effort.",
      resume: true, steer: false, stream: true, nativeSkills: true, nativeSubagents: true
    };
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
  }
}

export async function runClaude(ctx, { cwd, goal, access, model, effort, sessionId }) {
  const nativeId = sessionId ?? randomUUID();
  ctx.session(nativeId);
  const args = [
    "--print", "--output-format", "stream-json", "--verbose", "--strict-mcp-config",
    "--permission-prompts", "none",
    ...(access === "read-only"
      ? ["--permission-mode", "plan", "--tools", "Read,Glob,Grep"]
      : ["--permission-mode", "acceptEdits"]),
    ...(model ? ["--model", model] : []),
    ...(effort ? ["--effort", effort] : []),
    ...(sessionId ? ["--resume", sessionId] : ["--session-id", nativeId])
  ];
  ctx.checkpoint();
  const proc = launch("claude", args, cwd);
  let result;
  try {
    ctx.child(proc.pid, proc.stop);
    ctx.checkpoint();
    proc.stdin.end(goal);
    await readMessages(proc, event => {
      if (event.parent_tool_use_id) return;
      if (event.type === "system" && event.subtype === "init") {
        ctx.event("session", event.model);
      } else if (event.type === "assistant") {
        for (const block of event.message.content) {
          if (block.type === "tool_use") ctx.event("tool", block.name);
          if (block.type === "text") ctx.event("message", block.text);
        }
      } else if (event.type === "result") {
        result = event;
        ctx.usage(usage(event.usage, event.total_cost_usd));
      }
      if (event.session_id && event.session_id !== nativeId) {
        throw new Error("Claude returned a different session ID");
      }
    });
  } catch (error) {
    if (!result?.is_error) throw error;
  } finally {
    proc.stop();
    await proc.closed;
  }
  if (!result) throw new Error("Claude exited without a result");
  if (result.is_error || result.subtype !== "success") {
    throw new Error(result.result || result.errors?.join("\n") || result.subtype);
  }
  if (typeof result.result !== "string") throw new Error("Invalid Claude result");
  return result.result;
}
