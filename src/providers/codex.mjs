import { finalMessage } from "./codex-message.mjs";
import { usage } from "../usage.mjs";
import { VERSION } from "../version.mjs";
import { launch, readMessages } from "../process.mjs";
import { relative } from "node:path";

const timeoutMs = 20_000;
const input = text => [{ type: "text", text }];

function connect(cwd) {
  const proc = launch("codex", [
    "app-server", "-c", 'plugins."agents-muejeje@muejeje".enabled=false'
  ], cwd);
  let next = 0;
  const pending = new Map();
  const send = message => proc.stdin.write(JSON.stringify(message) + "\n");
  let failure;
  function request(method, params) {
    if (failure) return Promise.reject(failure);
    const id = ++next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Codex ${method} timed out`));
      }, timeoutMs);
      pending.set(id, message => {
        clearTimeout(timer);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
      });
      send({ id, method, params });
    });
  }
  const client = {
    request, pid: proc.pid, stop: proc.stop, closed: proc.closed,
    notify() {}, disconnected() {},
    async initialize() {
      await request("initialize", {
        clientInfo: { name: "agents_muejeje", title: "Agents Muejeje", version: VERSION }
      });
      send({ method: "initialized", params: {} });
    }
  };
  function disconnect(error) {
    failure = error ?? new Error("Codex disconnected before completing the turn");
    for (const reply of pending.values()) reply({ error: failure });
    pending.clear();
    client.disconnected(failure);
  }
  readMessages(proc, message => {
    if (message.id == null) {
      client.notify(message.method, message.params);
    } else if (message.method) {
      // No interactive approvals or escalation in an unattended child.
      send({ id: message.id, error: { code: -32601, message: "Unsupported server request" } });
    } else {
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    }
  }).then(() => disconnect(), disconnect);
  return client;
}

export async function inspectCodex(cwd, signal) {
  const client = connect(cwd);
  signal.addEventListener("abort", client.stop, { once: true });
  try {
    await client.initialize();
    const models = [];
    let cursor;
    const seen = new Set();
    do {
      if (seen.has(cursor)) throw new Error("Codex repeated model cursor");
      seen.add(cursor);
      const page = await client.request("model/list", { cursor });
      for (const model of page.data) {
        models.push({
          id: model.model || model.id, default: model.isDefault,
          defaultEffort: model.defaultReasoningEffort,
          efforts: model.supportedReasoningEfforts.map(option => option.reasoningEffort)
        });
      }
      cursor = page.nextCursor;
    } while (cursor);
    const { data } = await client.request("skills/list", { cwds: [cwd] });
    const skills = data.flatMap(entry => entry.skills.filter(s => s.enabled).map(s => s.name));
    return { models, skills, skillErrors: data.flatMap(entry => entry.errors ?? []).length,
      resume: true, steer: true, stream: true };
  } finally {
    signal.removeEventListener("abort", client.stop);
    client.stop();
    await client.closed;
  }
}

export async function runCodex(ctx, { cwd, goal, model, effort, access, sessionId }) {
  ctx.checkpoint();
  const client = connect(cwd);
  try {
    ctx.child(client.pid, client.stop);
    await client.initialize();
    ctx.checkpoint();
    const thread = await client.request(sessionId ? "thread/resume" : "thread/start", {
      threadId: sessionId, cwd, model, sandbox: access, approvalPolicy: "never"
    });
    ctx.checkpoint();
    const threadId = thread.thread.id;
    if (!threadId || (sessionId && threadId !== sessionId)) throw new Error("Unexpected Codex thread ID");
    const expected = access === "read-only" ? "readOnly" : "workspaceWrite";
    if (thread.approvalPolicy !== "never" || thread.sandbox?.type !== expected || relative(cwd, thread.cwd)) {
      throw new Error("Codex did not confirm the requested workspace and permission policy");
    }
    ctx.session(threadId);
    ctx.event("session", thread.model);
    // Notifications can arrive in the same stdout chunk as the start response.
    const early = [];
    client.notify = (method, params) => {
      if (params?.threadId !== threadId || !["item/started", "item/completed", "turn/completed", "thread/tokenUsage/updated"].includes(method)) return;
      if (early.length >= 256) throw new Error("Too many events before turn/start confirmation");
      early.push([method, params]);
    };
    ctx.checkpoint();
    const { turn } = await client.request("turn/start", { threadId, input: input(goal), model, effort });
    const turnId = turn.id;
    if (!turnId) throw new Error("Missing Codex turn ID");
    ctx.steer = text => {
      ctx.checkpoint();
      return client.request("turn/steer", { threadId, expectedTurnId: turnId, input: input(text) });
    };
    ctx.interrupt = async () => {
      const fallback = setTimeout(client.stop, 2000);
      client.closed.then(() => clearTimeout(fallback));
      try { await client.request("turn/interrupt", { threadId, turnId }); }
      catch { client.stop(); }
    };
    return await new Promise((resolve, reject) => {
      let lastMessage;
      client.disconnected = reject;
      client.notify = (method, params) => {
        if (params?.threadId !== threadId || (params.turnId ?? params.turn?.id) !== turnId) return;
        if (method === "thread/tokenUsage/updated") {
          ctx.usage(usage(params.tokenUsage?.last));
        } else if (method === "item/started") {
          ctx.event("item", params.item.type);
        } else if (method === "item/completed" && params.item.type === "agentMessage") {
          if (finalMessage(params.item)) lastMessage = params.item.text;
          ctx.event("message", params.item.text);
        } else if (method === "turn/completed") {
          const { status, error, items } = params.turn;
          if (status === "interrupted") ctx.cancel();
          if (status !== "completed") return reject(new Error(error?.message || status));
          const answer = items?.findLast(finalMessage)?.text ?? lastMessage;
          if (typeof answer !== "string") return reject(new Error("Codex ended without a final message"));
          resolve(answer);
        }
      };
      for (const event of early) client.notify(...event);
    });
  } finally {
    client.stop();
    await client.closed;
  }
}
