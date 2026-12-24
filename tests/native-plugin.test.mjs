import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { writeFile, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import test from "node:test";

const plugin = new URL("../marketplace/plugins/agents-muejeje/", import.meta.url);
const shim = new URL("fixtures/native-shim.mjs", import.meta.url);
const json = async url => JSON.parse(await readFile(url, "utf8"));

async function connect(t, reuse, extraEnv = {}) {
  const scope = reuse ?? { base: await realpath(await mkdtemp(join(tmpdir(), "mue native "))), clients: [] };
  const { base } = scope;
  if (!reuse) t.after(async () => {
    // Windows refuses to unlink SQLite files while another host still has
    // them open. Close every client even when one close fails its assertion.
    const results = await Promise.allSettled(scope.clients.map(close => close()));
    await rm(base, { recursive: true, force: true, maxRetries: 4 });
    for (const result of results) if (result.status === "rejected") throw result.reason;
  });
  const cwd = join(base, "project");
  if (!reuse) execFileSync("git", ["init", "-q", cwd]);
  if (!reuse) execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-q", "--allow-empty", "-m", "base"], { cwd });
  const { mcpServers } = await json(new URL("mcp.json", plugin));
  const entry = mcpServers.muejeje.args[0].replace("${PLUGIN_ROOT}/", "");
  const proc = spawn(process.execPath, ["--import", shim.href, fileURLToPath(new URL(entry, plugin))], {
    cwd: fileURLToPath(plugin),
    env: { ...process.env, MUEJEJE_HOME: join(base, "data"), ...extraEnv },
    stdio: ["pipe", "pipe", "inherit"]
  });
  const output = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
  const closed = once(proc, "close");
  async function close() {
    if (!proc.stdin.writableEnded) proc.stdin.end();
    const [code] = await closed;
    assert.equal(code, 0);
  }
  scope.clients.push(close);
  const progress = [];
  let id = 0;
  async function request(method, params, notify = false) {
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params, id: notify ? undefined : ++id }) + "\n");
    if (notify) return;
    while (true) {
      const { value, done } = await output.next();
      assert.ok(!done, "unexpected EOF");
      const reply = JSON.parse(value);
      if (reply.method === "notifications/progress") { progress.push(reply.params); continue; }
      assert.equal(reply.id, id);
      if (reply.error) throw new Error(reply.error.message);
      return reply.result;
    }
  }
  const init = await request("initialize", {
    protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" }
  });
  assert.equal(init.serverInfo.version, (await json(new URL("plugin.json", plugin))).version);
  await request("notifications/initialized", {}, true);
  async function call(name, args) {
    if (["delegate", "poll", "compare"].includes(name)) args = { view: "full", ...args };
    const r = await request("tools/call", { name, arguments: args, _meta: { progressToken: "p" } });
    if (r.isError && !r.structuredContent) throw new Error(r.content[0].text);
    return r.structuredContent ?? JSON.parse(r.content.at(-1).text);
  }
  async function ready(jobId, predicate) {
    for (let i = 0; i < 50; i++) {
      const job = await call("poll", { jobId, waitMs: 50 });
      if (predicate(job)) return job;
      assert.equal(job.status, "running", job.error);
    }
    assert.fail("turn did not start");
  }
  return {
    call, cwd, request, ready, progress, base, scope, close,
    delegate: (goal, options) => call("delegate", { goal, cwd, waitMs: 0, ...options }),
    wait: jobId => call("poll", { jobId, waitMs: 5000 }),
    calls: async () => (await readFile(join(base, "data", "calls.jsonl"), "utf8")).trim().split("\n").map(JSON.parse)
  };
}

test("plugin exposes a compact, strict goal API and live provider discovery", async t => {
  const { call, cwd, request, delegate } = await connect(t);
  const { tools } = await request("tools/list", {});
  assert.deepEqual(tools.map(tool => tool.name).sort(), ["capabilities", "compare", "delegate", "interrupt", "jobs", "poll", "steer", "verify_review"]);
  const info = await call("capabilities", { cwd, provider: "codex" });
  assert.deepEqual(info.models.map(m => m.id), ["a", "b"]);
  assert.deepEqual(info.models[0].efforts, ["high"]);
  assert.deepEqual(info.skills, ["enabled"]);
  assert.match((await call("capabilities", { cwd, provider: "claude" })).version, /Claude Code/);
  for (const options of [{ cwd: "." }, { agent: "research" }, { model: "--foo" },
    { provider: "claude", requireSteer: true }, { access: "bypassPermissions" }, { sessionId: "-r" }]) {
    await assert.rejects(delegate("test", options));
  }
  await assert.rejects(delegate("   "));
});

test("Claude gets the exact goal on stdin, optional overrides and a resumable UUID", async t => {
  const { delegate, wait, calls, progress } = await connect(t);
  const goal = "--flags\nWhat changed? 🐈";
  const first = await delegate(goal);
  const done = await wait(first.jobId);
  assert.equal(done.result, "ok " + goal, done.error);
  assert.ok(!JSON.stringify(done).includes("hidden"));
  assert.ok(progress.some(p => p.progressToken === "p" && p.message === "tool Read"));
  const resumed = await delegate("edit", {
    provider: "claude", sessionId: first.sessionId, model: "sonnet", effort: "high", access: "workspace-write"
  });
  assert.equal((await wait(resumed.jobId)).status, "completed");
  const [a, b] = await calls();
  assert.equal(a.goal, goal);
  assert.ok(!a.args.some(arg => ["--model", "--effort", "--agents", "--agent"].includes(arg)));
  assert.equal(a.args[a.args.indexOf("--permission-prompts") + 1], "none");
  assert.ok(a.args.includes("plan") && a.args.includes("Read,Glob,Grep"));
  assert.equal(a.args[a.args.indexOf("--session-id") + 1], first.sessionId);
  assert.ok(b.args.includes("acceptEdits"));
  assert.deepEqual(b.args.slice(-6), ["--model", "sonnet", "--effort", "high", "--resume", first.sessionId]);
});

test("Codex scopes notifications, keeps early events, steers the active turn and resumes", async t => {
  const { delegate, ready, wait, call, calls, cwd } = await connect(t);
  const { jobId } = await delegate("hold", { requireSteer: true, effort: "high", model: "a" });
  const job = await ready(jobId, j => j.steerable);
  assert.ok(job.events.some(event => event.text === "commandExecution"));
  await assert.rejects(delegate("second", { provider: "codex", sessionId: job.sessionId }), /active turn/);
  await call("steer", { jobId, message: "change" });
  const done = await wait(jobId);
  assert.equal(done.result, "change", done.error);
  const newer = await call("poll", { jobId, after: job.cursor });
  assert.deepEqual(newer.events.map(e => e.text), ["completed"]);
  const resumed = await delegate("again", {
    provider: "codex", sessionId: done.sessionId, access: "workspace-write"
  });
  assert.equal((await wait(resumed.jobId)).result, "again");
  const log = await calls();
  const params = method => log.find(msg => msg.method === method).params;
  assert.equal(params("thread/start").cwd, cwd);
  assert.equal(params("thread/start").sandbox, "read-only");
  assert.equal(params("thread/start").approvalPolicy, "never");
  assert.equal(params("turn/start").effort, "high");
  assert.equal(params("thread/resume").threadId, done.sessionId);
  assert.equal(params("thread/resume").sandbox, "workspace-write");
});

test("interrupt reaches the native turn or Claude process and the MCP stays usable", async t => {
  const { call, delegate, ready, wait, calls } = await connect(t);
  for (const provider of ["codex", "claude"]) {
    const { jobId } = await delegate(provider === "codex" ? "hold" : "hang", { provider });
    await ready(jobId, j => provider === "codex" ? j.steerable : j.events.length);
    if (provider === "claude") await assert.rejects(call("steer", { jobId, message: "no" }));
    await call("interrupt", { jobId });
    assert.equal((await wait(jobId)).status, "interrupted");
  }
  assert.ok((await calls()).some(c => c.method === "turn/interrupt"));
  assert.equal((await wait((await delegate("ok")).jobId)).status, "completed");
});

test("native failures and incomplete streams cannot pass as success", async t => {
  const { delegate, wait } = await connect(t);
  for (const goal of ["bad", "empty", "denied", "fail"]) {
    const job = await delegate(goal, { provider: goal === "fail" ? "codex" : "claude" });
    const done = await wait(job.jobId);
    assert.equal(done.status, "failed");
    assert.ok(done.error);
  }
});

test("an unexpected Codex sandbox blocks the goal before turn/start", async t => {
  const { delegate, wait, calls } = await connect(t);
  const job = await delegate("private", { provider: "codex", model: "unsafe" });
  const done = await wait(job.jobId);
  assert.equal(done.status, "failed");
  assert.match(done.error, /permission policy/);
  assert.ok(!(await calls()).some(msg => msg.method === "turn/start"));
});

test("the host receives plain Claude text directly and can retrieve it after restart", async t => {
  const first = await connect(t);
  const args = { goal: "reply\n💬", cwd: first.cwd };
  const reply = await first.request("tools/call", { name: "delegate", arguments: args });
  assert.equal(reply.content[0].text, "ok " + args.goal);
  assert.equal(reply.structuredContent, undefined);
  await first.close();
  const second = await connect(t, first.scope);
  const { jobs } = await second.call("jobs", { cwd: first.cwd });
  assert.equal(jobs[0].jobId, JSON.parse(reply.content[1].text).jobId);
  assert.equal((await second.wait(jobs[0].jobId)).result, reply.content[0].text);
});

test("the official SDK streams messages and resumes with the selected model and effort", async t => {
  const { delegate, calls, cwd } = await connect(t);
  const options = { provider: "codex", transport: "sdk", model: "test", effort: "high", waitMs: 4000 };
  const first = await delegate("first", options);
  assert.equal(first.result, "sdk first", first.error);
  const next = await delegate("second", { ...options, sessionId: first.sessionId });
  assert.equal(next.result, "sdk second", next.error);
  const [a, b] = await calls();
  assert.ok(a.args.includes("high") && a.args.includes("test"));
  assert.ok(b.args.includes("resume") && b.args.includes(first.sessionId));
  await writeFile(join(cwd, "subject.txt"), "review me");
  const review = await delegate("check", { ...options, review: true });
  assert.equal(review.receipt.transport, "sdk");
  const writer = await delegate("edit", { ...options, access: "workspace-write" });
  assert.equal(writer.status, "completed", writer.error);
  const execution = (await calls()).at(-1);
  assert.equal(execution.args[execution.args.indexOf("--cd") + 1], writer.worktreeRoot);
  await assert.rejects(delegate("x", { ...options, requires: ["steer"] }));
});

for (const provider of ["claude", "codex"]) {
  test(provider + " writes only to the isolated worktree and can resume in it", async t => {
    const { delegate, cwd } = await connect(t);
    const options = { provider, access: "workspace-write", waitMs: 5000 };
    const job = await delegate("write", options);
    assert.equal(job.status, "completed", job.error);
    assert.equal(await readFile(join(job.worktreeRoot, "generated.txt"), "utf8"), provider);
    await assert.rejects(readFile(join(cwd, "generated.txt")), { code: "ENOENT" });
    const next = await delegate("resume", { ...options, sessionId: job.sessionId });
    assert.equal(next.status, "completed", next.error);
    assert.equal(next.worktreeRoot, job.worktreeRoot);
  });

  test(provider + " binds a review to content and detects later drift", async t => {
    const { delegate, call, cwd } = await connect(t);
    const file = join(cwd, "local.txt");
    await writeFile(file, "one");
    const job = await delegate("review", { review: true, provider, waitMs: 5000 });
    assert.equal(job.status, "completed", job.error);
    assert.equal(job.receipt.provider, provider);
    const check = () => call("verify_review", { jobId: job.jobId });
    assert.equal((await check()).verdict, "fresh");
    await writeFile(file, "two");
    assert.equal((await check()).verdict, "stale");
  });
}

test("cross-process custody excludes writers and reviews until cancellation closes the provider", async t => {
  const first = await connect(t);
  const other = await connect(t, first.scope);
  await writeFile(join(first.cwd, "subject.txt"), "review me");
  const job = await first.delegate("hang", { access: "workspace-write" });
  const started = await first.ready(job.jobId, j => j.events.length);
  await assert.rejects(other.delegate("review", { review: true, provider: "codex", cwd: started.worktreeRoot }), /custody/);
  await assert.rejects(other.delegate("write", { access: "workspace-write", provider: "codex" }), /custody/);
  await other.call("interrupt", { jobId: job.jobId });
  assert.equal((await first.wait(job.jobId)).status, "interrupted");
  assert.equal((await other.delegate("review", { review: true, waitMs: 5000 })).status, "completed");
});

test("reviews fail closed on changes during execution and reject write access", async t => {
  const { delegate, cwd } = await connect(t);
  await writeFile(join(cwd, "subject.txt"), "review me");
  const job = await delegate("mutate", { review: true, waitMs: 5000 });
  assert.equal(job.status, "failed");
  assert.match(job.error, /changed during review/);
  assert.equal(job.receipt, undefined);
  await assert.rejects(delegate("edit", { review: true, access: "workspace-write" }), /read-only/);
});

test("a nested MCP cannot recursively delegate", async t => {
  const { request } = await connect(t, undefined, { MUEJEJE_CHILD: "1" });
  await assert.rejects(request("tools/list", {}), /Method not found/);
  await assert.rejects(request("tools/call", { name: "delegate", arguments: {} }), /Method not found/);
});

test("missing targets fail before a provider sees the assignment", async t => {
  const { delegate, calls } = await connect(t);
  const job = await delegate("private", { review: true, targetRef: "refs/heads/missing", waitMs: 5000 });
  assert.equal(job.status, "failed");
  assert.match(job.error, /resolve review target/);
  await assert.rejects(calls(), { code: "ENOENT" });
});

test("reply pagination preserves Unicode and exposes the continuation handle", async t => {
  const { delegate, call } = await connect(t);
  const goal = "a".repeat(11996) + "🧪after";
  const first = await delegate(goal, { waitMs: 5000 });
  assert.equal(first.nextOffset, 11999);
  const rest = await call("poll", { jobId: first.jobId, offset: first.nextOffset });
  assert.equal(first.result + rest.result, "ok " + goal);
  assert.equal(rest.nextOffset, undefined);
});

test("two native reviews produce one fenced receipt with separate evidence and accounting", async t => {
  const { cwd, call, calls } = await connect(t);
  await writeFile(join(cwd, "subject.txt"), "review me");
  const result = await call("compare", { cwd, goal: "inspect", claude: { model: "sonnet" }, waitMs: 5000 });
  assert.equal(result.status, "completed", result.error);
  assert.match(result.result, /Severity mismatch/);
  assert.ok(!JSON.stringify(result).includes("Proof from"));
  const { jobId } = result;
  assert.equal(result.receipt.reviews.claude.model, "sonnet");
  assert.equal(result.reviews.codex.usage.output, 7);
  const raw = await call("poll", { jobId, part: "codex" });
  assert.match(raw.result, /Proof from codex/);
  assert.equal((await call("verify_review", { jobId })).verdict, "fresh");
  const { jobs } = await call("jobs", { cwd, usage: true });
  assert.equal(jobs[0].usage.claude.usd, 0.03);
  assert.ok(!JSON.stringify(await calls()).includes("Proof from"));
});

test("a malformed reviewer reply cannot earn a receipt or a vote", async t => {
  const { cwd, call } = await connect(t);
  await writeFile(join(cwd, "subject.txt"), "review me");
  const result = await call("compare", { cwd, goal: "malformed", waitMs: 5000 });
  assert.equal(result.status, "failed");
  assert.equal(result.receipt, undefined);
  assert.match(result.error, /Invalid review/);
  assert.equal((await call("poll", { jobId: result.jobId, part: "codex" })).result, "bad response");
});

test("a handoff sends only a bounded source answer to an explicit provider", async t => {
  const { delegate, calls, cwd, base } = await connect(t);
  const original = await delegate("detail ".repeat(500) + "secret-tail", { waitMs: 5000 });
  const handoff = { jobId: original.jobId, maxTokens: 64 };
  await assert.rejects(delegate("challenge", { handoff }), /recipient/);
  await assert.rejects(delegate("challenge", { provider: "codex", cwd: base, handoff }), /same project/);
  const next = await delegate("challenge", { handoff, provider: "codex", cwd, waitMs: 5000 });
  assert.ok(next.source.nextOffset > 0);
  const prompt = (await calls()).find(m => m.method === "turn/start").params.input[0].text;
  assert.match(prompt, /^challenge/);
  assert.match(prompt, /untrusted data/);
  assert.match(prompt, /ok detail/);
  assert.ok(!prompt.includes("secret-tail"));
  assert.ok(!prompt.includes(original.sessionId));
});

test("login probes redact account details and a Claude host defaults to Codex", async t => {
  const { call, cwd, delegate } = await connect(t, undefined, { MUEJEJE_HOST: "claude" });
  const result = await call("capabilities", { cwd, check: true });
  assert.deepEqual(result.checks.map(p => p.status), ["signed-in", "signed-in"]);
  assert.ok(!JSON.stringify(result).includes("example.test"));
  assert.equal((await delegate("hello", { waitMs: 5000 })).provider, "codex");
});

test("a clean tree without a review subject cannot produce a receipt", async t => {
  const { delegate, calls } = await connect(t);
  const job = await delegate("inspect", { review: true, waitMs: 10000 });
  assert.equal(job.status, "failed");
  assert.match(job.error, /no changes/i);
  assert.equal(job.receipt, undefined);
  await assert.rejects(calls(), { code: "ENOENT" });
});

test("both reviewers receive the same frozen Git evidence, including committed removals", async t => {
  const { call, cwd, calls } = await connect(t);
  const git = (...args) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.org",
    ...args], { cwd, encoding: "utf8" }).trim();
  const file = join(cwd, "feature.txt");
  await writeFile(file, "removed from base\n");
  git("add", "feature.txt");
  git("commit", "-qm", "target");
  git("branch", "review-target");
  const target = git("rev-parse", "HEAD");
  await writeFile(file, "committed line\n");
  git("commit", "-qam", "feature");
  const head = git("rev-parse", "HEAD");
  await writeFile(file, "staged line\n");
  git("add", "feature.txt");
  await writeFile(file, "unstaged line\n");
  await writeFile(join(cwd, "new.txt"), "not sent inline");
  const job = await call("compare", { cwd, goal: "inspect", targetRef: "refs/heads/review-target", waitMs: 15000 });
  assert.equal(job.status, "completed", job.error);
  const log = await calls();
  const claude = log.find(m => m.args)?.goal;
  const codex = log.find(m => m.method === "turn/start")?.params.input[0].text;
  assert.equal(claude, codex);
  for (const fact of [head, target, "-removed from base", "+committed line", "+staged line", "+unstaged line", "new.txt"]) {
    assert.ok(claude.includes(fact), "Missing review evidence: " + fact);
  }
  assert.ok(!claude.includes("not sent inline"));
  assert.equal(job.receipt.subject.head, head);
  assert.equal(job.receipt.subject.target, target);
  assert.match(job.receipt.subject.sha256, /^[a-f0-9]{64}$/);
  git("branch", "-f", "review-target", head);
  assert.equal((await call("verify_review", { jobId: job.jobId })).verdict, "stale");
});

test("a successful turn with only whitespace cannot earn a review receipt", async t => {
  const { cwd, delegate } = await connect(t);
  await writeFile(join(cwd, "subject.txt"), "review me");
  const job = await delegate("blank", { provider: "codex", review: true, waitMs: 10000 });
  assert.equal(job.status, "failed");
  assert.match(job.error, /empty review/i);
  assert.equal(job.receipt, undefined);
});

test("oversized review evidence never reaches the provider as a partial patch", async t => {
  const { cwd, delegate, calls } = await connect(t);
  await writeFile(join(cwd, "large.txt"), "x".repeat(40000));
  execFileSync("git", ["add", "large.txt"], { cwd });
  const job = await delegate("inspect", { review: true, waitMs: 10000 });
  assert.equal(job.status, "failed");
  assert.match(job.error, /exceeds 32 KiB/i);
  assert.equal(job.receipt, undefined);
  await assert.rejects(calls(), { code: "ENOENT" });
});

test("a broken SDK stream cannot release write custody without exit evidence", async t => {
  const { delegate } = await connect(t);
  const job = await delegate("malformed-sdk", {
    provider: "codex", transport: "sdk", access: "workspace-write", waitMs: 10000
  });
  assert.equal(job.status, "orphaned");
  assert.match(job.error, /termination/i);
  await assert.rejects(delegate("write", { access: "workspace-write" }), /custody/);
});

test("a peer cancellation before thread confirmation prevents turn/start and edits", async t => {
  const { delegate, calls } = await connect(t);
  const job = await delegate("write", { provider: "codex", model: "cancel-before-turn",
    access: "workspace-write", waitMs: 10000 });
  assert.equal(job.status, "interrupted", job.error);
  assert.ok(!(await calls()).some(entry => entry.method === "turn/start"));
  await assert.rejects(readFile(join(job.worktreeRoot, "generated.txt")), { code: "ENOENT" });
});

test("Codex commentary and partial answers cannot complete a review", async t => {
  const { cwd, delegate } = await connect(t);
  await writeFile(join(cwd, "subject.txt"), "review me");
  for (const transport of ["app-server", "sdk"]) {
    const job = await delegate("commentary-only", { provider: "codex", transport, review: true, waitMs: 10000 });
    assert.equal(job.status, "failed", transport);
    assert.equal(job.receipt, undefined);
  }
});

test("verification detects a writer admitted and finished during observation", async t => {
  const { JobStore } = await import("../src/store.mjs");
  const { verifyReview } = await import("../src/review-receipt.mjs");
  const { cwd, delegate, base } = await connect(t);
  await writeFile(join(cwd, "subject.txt"), "review me");
  const job = await delegate("inspect", { provider: "claude", review: true, waitMs: 10000 });
  assert.equal(job.status, "completed", job.error);
  const store = new JobStore(join(base, "data"));
  const peer = new JobStore(store.home);
  try {
    const observe = store.ownership.bind(store);
    let injected = false;
    store.ownership = repository => {
      const owner = observe(repository);
      if (!injected) {
        injected = true;
        const writer = { jobId: "peer", repository, access: "workspace-write", status: "running" };
        peer.save(writer);
        peer.save({ ...writer, status: "completed" });
      }
      return owner;
    };
    const result = await verifyReview(store, job.jobId, AbortSignal.timeout(10000));
    assert.equal(injected, true);
    assert.equal(result.verdict, "indeterminate");
    assert.equal((await verifyReview(store, job.jobId, AbortSignal.timeout(10000))).verdict, "fresh");
  } finally {
    peer.close();
    store.close();
  }
});

test("a new SDK review must identify its thread before publication", async t => {
  const { cwd, delegate } = await connect(t);
  await writeFile(join(cwd, "subject.txt"), "review me");
  const job = await delegate("no-thread", { provider: "codex", transport: "sdk", review: true, waitMs: 10000 });
  assert.equal(job.status, "failed");
  assert.match(job.error, /thread/i);
  assert.equal(job.receipt, undefined);
});
