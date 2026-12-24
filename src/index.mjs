import { render } from "./context.mjs";
import { diagnose } from "./diagnostics.mjs";
import { realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, parse } from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import { Delegator } from "./delegate-agent.mjs";
import { catalog, features, names, selectProvider, transports } from "./provider-registry.mjs";
import { JobStore } from "./store.mjs";
import { verifyReview } from "./review-receipt.mjs";
import { VERSION } from "./version.mjs";

const cwd = z.string().min(1).describe("Absolute path of the trusted project directory.");
const provider = z.enum(names);
const goal = z.string().max(100_000).refine(value => value.trim().length > 0);
const option = z.string().max(200).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/+@-]*$/);
const jobId = z.uuid();
const wait = z.int().min(0).max(25_000);

async function project(path) {
  if (!isAbsolute(path)) throw new Error("cwd must be absolute");
  const dir = await realpath(path);
  if (dir === parse(dir).root || !(await stat(dir)).isDirectory() ||
      (process.env.PLUGIN_ROOT && dir === await realpath(process.env.PLUGIN_ROOT)) ||
      dir === dirname(fileURLToPath(import.meta.url))) throw new Error("Expected a project directory");
  return dir;
}

const maxTokens = z.int().min(64).max(8192).optional();
const output = { view: z.enum(["compact", "status", "full"]).optional(), maxTokens };
const selection = { model: option.optional(), effort: option.optional() };
const targetRef = z.string().max(200).optional();

async function submit(args, signal, progress) {
  const job = await jobs.start(args, signal);
  if (!args.waitMs) return job;
  try { return await jobs.poll({ jobId: job.jobId, waitMs: args.waitMs }, signal, progress); }
  catch (error) {
    if (signal.aborted) jobs.interrupt(job.jobId);
    throw error;
  }
}

function createServer() {
  const server = new McpServer({ name: "agents-muejeje", version: VERSION });
  if (!jobs) return server;

  function tool(name, description, fields, action) {
    server.registerTool(name, { description, inputSchema: z.strictObject(fields) }, async (args, ctx) => {
      try {
        const req = ctx.mcpReq;
        const signal = req.signal;
        if (args.cwd !== undefined) args.cwd = await project(args.cwd);
        signal.throwIfAborted();
        let nextProgress = 0;
        const progress = event => {
          if (args.view !== "full" && (event.type.endsWith("message") || args.view === "status")) return;
          if (args.view !== "full" && event.type !== "status" && Date.now() < nextProgress) return;
          nextProgress = Date.now() + 1500;
          const progressToken = req._meta?.progressToken;
          if (progressToken != null) req.notify({ method: "notifications/progress", params: {
            progressToken, progress: event.cursor, message: event.type + " " + event.text
          } }).catch(() => {});
        };
        return render(await action(args, signal, progress), args);
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: error.message }] };
      }
    });
  }

  tool("capabilities", "List adapters. With cwd use check for local login checks or provider for live model and skill discovery.",
    { provider: provider.optional(), cwd: cwd.optional(), check: z.boolean().optional() }, async ({ provider, cwd, check }, signal) => {
      if (check) {
        if (!cwd) throw new Error("Diagnostics require cwd");
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
        return { checks: await Promise.all((provider ? [provider] : names).map(name => diagnose(name, cwd, deadline))) };
      }
      if (!provider) return { adapters: catalog };
      if (!cwd) throw new Error("Live discovery requires cwd");
      const adapter = selectProvider({ provider });
      const info = await adapter.inspect(cwd, AbortSignal.any([signal, AbortSignal.timeout(35_000)]));
      return { provider, cwd, ...info };
    });

  tool("delegate", "Send a goal to Claude or Codex. Set waitMs=0 for background. Only authorize worktree writes or cross-provider handoff when requested. Compact reply defaults to 1024 tokens.", {
    goal, cwd, provider: provider.optional(), transport: z.enum(transports).optional(),
    requires: z.array(z.enum(features)).optional(), requireSteer: z.boolean().optional(),
    access: z.enum(["read-only", "workspace-write"]).default("read-only"),
    review: z.boolean().default(false).describe("Send repository-wide patches and changed paths for a receipt."), targetRef, ...selection, sessionId: z.uuid().optional(),
    handoff: z.strictObject({ jobId, offset: z.int().nonnegative().optional(), maxTokens }).optional(),
    waitMs: wait.default(20_000), ...output
  }, submit);

  tool("compare", "Send repository-wide patches and changed paths to Claude and Codex for independent reviews. Costs two turns. Poll part for evidence.", {
    goal, cwd, targetRef, claude: z.strictObject(selection).optional(), codex: z.strictObject(selection).optional(),
    waitMs: wait.default(20_000), ...output
  }, (args, signal, progress) => submit({ ...args, comparison: true, review: true, access: "read-only" }, signal, progress));

  tool("poll", "Read a reply page by nextOffset or literal match. Use status for a cheap check, full for events, usage and receipts.", {
    jobId, after: z.int().nonnegative().default(0), waitMs: wait.default(0), offset: z.int().nonnegative().default(0),
    match: z.string().min(1).max(256).optional(), part: provider.optional(), ...output
  }, (...args) => jobs.poll(...args));
  tool("jobs", "Recent jobs in this workspace. Set usage for reported token and cost data.", {
    cwd, limit: z.int().min(1).max(20).default(5), usage: z.boolean().optional()
  }, ({ cwd, limit, usage }) => {
    const recent = store.recent(cwd, limit);
    if (usage) for (const item of recent) {
      const job = store.get(item.jobId);
      item.usage = job.reviews ? Object.fromEntries(Object.entries(job.reviews).map(([k,r]) => [k, r.usage ?? null])) : job.usage ?? null;
    }
    return { jobs: recent };
  });
  tool("steer", "Append guidance to a running, steerable Codex turn.", { jobId, message: goal }, args => jobs.steer(args));
  tool("interrupt", "Cancel a job. Poll to confirm termination.", { jobId }, ({ jobId }) => jobs.interrupt(jobId));
  tool("verify_review", "Recheck receipt integrity and current Git changes. Freshness never implies approval.",
    { jobId, full: z.boolean().optional() }, async ({ jobId, full }, signal) => {
      const check = await verifyReview(store, jobId, signal);
      return full || !check.receipt ? check : { verdict: check.verdict, reviewId: check.receipt.reviewId };
    });
  return server;
}

const store = process.env.MUEJEJE_CHILD ? null : new JobStore();
const jobs = store && new Delegator(store);
const transport = await serveStdio(createServer);
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  await jobs?.close();
  await transport.close();
  store?.close();
  process.stdin.pause();
}
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, shutdown);
process.stdin.once("end", shutdown);
