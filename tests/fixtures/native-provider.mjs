import assert from "node:assert/strict";
import { createInterface } from "node:readline";
import { appendFileSync, writeFileSync } from "node:fs";

const [provider, ...args] = process.argv.slice(2);
const log = entry => appendFileSync(process.env.HOME + "/calls.jsonl", JSON.stringify(entry) + "\n");
const send = message => console.log(JSON.stringify(message));
const id = "01942d80-18e1-785e-970c-eec9ea5439e3";

assert.equal(process.env.MUEJEJE_CHILD, "1");
if (args[0] === "auth") {
  send({ loggedIn: true, email: "must-not-leak@example.test" });
  process.exit(0);
}
if (provider === "codex" && args[0] === "--version") {
  console.log("codex-cli 0.180.0");
  process.exit(0);
}
if (args[0] === "login") process.exit(0);
function review(goal) {
  if (goal.startsWith("blank\n")) return "   ";
  if (!goal.includes("Review independently.")) return;
  if (goal.startsWith("malformed") && provider === "codex") return "bad response";
  return JSON.stringify({ findings: [{ file: "src/file.ts", line: 5, title: "Missing null check",
    severity: provider === "claude" ? "P1" : "P2", evidence: "Proof from " + provider }] });
}
if (provider === "claude") {
  if (args.includes("--version")) {
    console.log("2.1.357 (Claude Code)");
    process.exit(0);
  }
  let goal = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) goal += chunk;
  log({ args, goal });
  if (goal === "write") writeFileSync("generated.txt", "claude");
  if (goal.startsWith("mutate\n") || goal === "mutate") writeFileSync("unexpected.txt", "mutation");
  const session_id = args[args.indexOf(args.includes("--resume") ? "--resume" : "--session-id") + 1];
  send({ type: "system", subtype: "init", model: "test", session_id });
  if (goal === "hang") setInterval(() => {}, 5000);
  else if (goal === "bad") console.log("not JSON");
  else if (goal === "denied") {
    send({ type: "result", is_error: true, subtype: "error", result: "denied" });
    process.exitCode = 1;
  } else if (goal !== "empty") {
    send({ type: "assistant", message: { content: [
      { type: "thinking", thinking: "hidden" }, { type: "tool_use", name: "Read" }
    ] } });
    send({ type: "result", subtype: "success", session_id, usage: { input_tokens: 22, output_tokens: 15 }, total_cost_usd: 0.03, result: review(goal) ?? "ok " + goal });
  }
} else if (args[0] === "exec") {
  if (args.includes("--help")) { console.log("  --effort <level>"); process.exit(0); }
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  log({ args, goal: text });
  if (!text.startsWith("no-thread")) send({ type: "thread.started", thread_id: id });
  if (text === "malformed-sdk") console.log("not-json");
  if (text.startsWith("commentary-only")) {
    for (const phase of ["commentary", "partial_answer"]) {
      send({ type: "item.completed", item: { type: "agent_message", phase, text: "Review starting" } });
    }
  } else send({ type: "item.completed", item: { type: "agent_message", text: "sdk " + text } });
  send({ type: "turn.completed", usage: { input_tokens: 10, output_tokens: 5 } });
} else {
  assert.equal(args[0], "app-server");
  let initialized = false;
  const turn = { id: "turn-1", status: "completed" };
  const notification = (method, params) => send({ method, params: { threadId: id, ...params } });
  for await (const line of createInterface({ input: process.stdin })) {
    const message = JSON.parse(line);
    log(message);
    const { method, params } = message;
    const reply = result => send({ id: message.id, result });
    if (method === "initialize") { reply({}); continue; }
    if (method === "initialized") { initialized = true; continue; }
    assert.ok(initialized);
    switch (method) {
      case "model/list":
        reply({ data: [{ model: params.cursor ? "b" : "a", isDefault: !params.cursor,
          defaultReasoningEffort: "high", supportedReasoningEfforts: [{ reasoningEffort: "high" }]
        }], nextCursor: params.cursor ? null : "2" });
        break;
      case "skills/list":
        reply({ data: [{ errors: [], skills: [{ name: "enabled", enabled: true }, { name: "disabled", enabled: false }] }] });
        break;
      case "thread/start":
      case "thread/resume":
        if (params.model === "cancel-before-turn") {
          const { JobStore } = await import("../../src/store.mjs");
          const peer = new JobStore(process.env.HOME);
          const { repository } = await import("../../src/worktree-manager.mjs");
          try { peer.cancel(peer.ownership((await repository(params.cwd)).key).executionId); }
          finally { peer.close(); }
        }
        reply({ thread: { id: params.threadId || id }, model: "test", cwd: params.cwd,
          approvalPolicy: params.approvalPolicy, sandbox: { type: params.model === "unsafe" ? "dangerFullAccess" :
            params.sandbox === "read-only" ? "readOnly" : "workspaceWrite" } });
        break;
      case "turn/start": {
        assert.equal(params.threadId, id);
        const goal = params.input[0].text;
        if (goal === "write") writeFileSync("generated.txt", "codex");
        if (goal === "fail") {
          send({ id: message.id, error: { code: -1, message: "turn refused" } });
          break;
        }
        notification("item/started", { turnId: turn.id, item: { type: "commandExecution" } });
        reply({ turn: { id: turn.id } });
        notification("turn/completed", { turn: { id: "other", status: "failed" } });
        if (goal === "hold") break;
        notification("thread/tokenUsage/updated", { turnId: turn.id, tokenUsage: { last: { inputTokens: 5, outputTokens: 7 } } });
        if (goal.startsWith("commentary-only")) {
          const item = { type: "agentMessage", phase: "commentary", text: "Review starting" };
          notification("item/completed", { turnId: turn.id, item });
          notification("turn/completed", { turn: { ...turn, items: [{ ...item, phase: "partial_answer" }] } });
          break;
        }
        notification("item/completed", { turnId: turn.id, item: { type: "agentMessage", text: review(goal) ?? goal } });
        notification("turn/completed", { turn });
        break;
      }
      case "turn/steer":
        assert.equal(params.expectedTurnId, turn.id);
        reply({ turnId: turn.id });
        notification("turn/completed", { turn: { ...turn, items: [{ type: "agentMessage", text: params.input[0].text }] } });
        break;
      case "turn/interrupt":
        assert.equal(params.turnId, turn.id);
        reply({});
        notification("turn/completed", { turn: { ...turn, status: "interrupted" } });
        break;
      default: throw new Error("Unexpected request");
    }
  }
}
