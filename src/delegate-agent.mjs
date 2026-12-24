import { compare } from "./comparison.mjs";
import { handoff } from "./context.mjs";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { selectProvider } from "./provider-registry.mjs";
import { prepareWorktree, repository } from "./worktree-manager.mjs";
import { capture, makeReceipt } from "./review-receipt.mjs";

const active = job => ["running", "interrupting"].includes(job.status);

export function failureStatus(job, cause, signal) {
  if (job.access === "workspace-write" && cause?.sideEffectsUnproven && !cause.terminationProven) {
    return "orphaned";
  }
  return (signal.aborted ? signal.reason : cause)?.name === "AbortError" ? "interrupted" : "failed";
}

function snapshot(job, after = 0, part) {
  const { repository, pid, children, parts, result, ...info } = job;
  const events = job.events.filter(event => event.cursor > after);
  if (part && !active(job) && !parts?.[part]) throw new Error("No report for that provider");
  return { ...info, events, missedEvents: (events[0]?.cursor ?? 0) > after + 1,
    result: part ? parts?.[part] : result };
}

export class Delegator {
  #running = new Map();
  #closing = false;

  constructor(store, timeoutMs = 30 * 60_000) {
    this.store = store;
    this.timeoutMs = timeoutMs;
  }

  async start(options, signal) {
    const { cwd, sessionId, review, targetRef, model, effort, access = "read-only" } = options;
    if (review && access !== "read-only") throw new Error("Reviews require read-only access");
    if (!review && targetRef) throw new Error("targetRef requires review");
    if (sessionId && !options.provider) throw new Error("Specify the original provider to resume");
    const previous = sessionId && this.store.previous(options.provider, sessionId);
    if (previous && previous.cwd !== cwd) throw new Error("Session belongs to another workspace");
    if (previous && previous.status === "orphaned") throw new Error("Recover the orphaned session first");
    const transfer = options.handoff && handoff(this.store, options);
    if (transfer) options = { ...options, goal: transfer.goal };
    const adapter = options.comparison ? { name: "comparison", transport: "parallel", run: compare }
      : selectProvider({ ...options, transport: options.transport ?? previous?.transport });
    const write = access === "workspace-write";
    const repo = (write || review || previous?.worktreeRoot) ? await repository(cwd, signal) : null;
    signal.throwIfAborted();
    if (this.#closing) throw new Error("Server is stopping");
    const slots = options.comparison ? 2 : 1;
    const used = [...this.#running.values()].reduce((n, task) => n + task.slots, 0);
    if (used + slots > 4) throw new Error("Not enough free delegation slots");
    const job = {
      jobId: randomUUID(), provider: adapter.name, transport: adapter.transport, cwd, access,
      model, effort, review, targetRef, sessionId, source: transfer?.source, status: "running", steerable: false,
      repository: write || review ? repo.key : undefined,
      worktreeRoot: previous?.worktreeRoot, baseCommit: previous?.baseCommit,
      events: [], cursor: 0, startedAt: new Date().toISOString()
    };
    this.store.reconcile();
    this.store.save(job);
    const controller = new AbortController();
    const save = () => this.store.save(job);
    const ctx = {
      signal: controller.signal,
      cancel: () => controller.abort(),
      checkpoint: () => {
        if (this.store.cancelled(job.jobId)) controller.abort();
        controller.signal.throwIfAborted();
      },
      child: (pid, stop) => {
        ctx.interrupt = stop;
        job.pid = pid;
        try { save(); } catch (error) { stop(); throw error; }
      },
      recordChild: (name, pid) => {
        job.children ??= {};
        job.children[name] = pid;
        save();
      },
      usage: value => { job.usage = value; },
      session: id => {
        if (!id || (job.sessionId && job.sessionId !== id)) throw new Error("Unexpected native session ID");
        job.sessionId = id;
        save();
      },
      event: (type, value) => {
        if (job.events.length >= 32) job.events.shift();
        job.events.push({ cursor: ++job.cursor, type, text: String(value ?? "").slice(0, 320) });
      }
    };
    const task = { job, ctx, controller, slots };
    this.#running.set(job.jobId, task);
    task.done = this.#execute(task, options, adapter, repo, save).catch(error => {
      // Persistence failure must never turn into a successful review or release a lock.
      console.error("Cannot persist final job state:", error.message);
    });
    return snapshot(job);
  }

  async #execute({ job, ctx, controller }, options, adapter, repo, save) {
    const stop = () => {
      job.status = "interrupting";
      job.steerable = false;
      ctx.interrupt?.();
      ctx.event("status", job.status);
    };
    ctx.signal.addEventListener("abort", stop, { once: true });
    const timeout = setTimeout(() => controller.abort(new Error("Delegation timed out")), this.timeoutMs);
    let savedCursor = -1;
    const sync = setInterval(() => {
      try {
        if (this.store.cancelled(job.jobId)) ctx.cancel();
        const steerable = !ctx.signal.aborted && !!ctx.steer;
        if (savedCursor !== job.cursor || job.steerable !== steerable) {
          job.steerable = steerable;
          save();
          savedCursor = job.cursor;
        }
      } catch (error) { controller.abort(error); }
    }, 500);
    try {
      ctx.checkpoint();
      job.effectiveCwd = job.access === "workspace-write" || job.worktreeRoot
        ? await prepareWorktree(job, repo, this.store.home, ctx.signal, save, ctx.checkpoint)
        : job.cwd;
      ctx.checkpoint();
      const before = job.review && await capture(job, this.store, ctx.signal);
      const goal = job.review ? options.goal + "\n\n" + before.block : options.goal;
      ctx.checkpoint();
      const result = await adapter.run(ctx, { ...options, goal, cwd: job.effectiveCwd, access: job.access }, job);
      ctx.checkpoint();
      if (typeof result !== "string" || result.length > 1_000_000) throw new Error("Invalid or oversized native result");
      if (job.review && !result.trim()) throw new Error("Empty review response");
      if (job.review) {
        const after = await capture(job, this.store, ctx.signal, before.changeSetId);
        if (before.changeSetId !== after.changeSetId || before.subject.sha256 !== after.subject.sha256) {
          throw new Error("Change set changed during review. No receipt issued.");
        }
      }
      ctx.checkpoint();
      job.result = result;
      if (job.review) job.receipt = makeReceipt(job, before, options.goal);
      job.status = "completed";
    } catch (cause) {
      const error = ctx.signal.aborted ? ctx.signal.reason : cause;
      job.status = failureStatus(job, cause, ctx.signal);
      if (job.status === "orphaned") {
        job.error = "Writer termination unproven. Confirm that all processes stopped before recovery.";
      }
      if (job.status === "failed") job.error = String(error?.message || "Native turn failed").slice(0, 2000);
      delete job.result;
      delete job.receipt;
    } finally {
      clearTimeout(timeout);
      clearInterval(sync);
      ctx.signal.removeEventListener("abort", stop);
      job.steerable = false;
      job.finishedAt = new Date().toISOString();
      try {
        ctx.event("status", job.status);
        try { save(); }
        catch (error) {
          if (error.name !== "AbortError" || job.status !== "completed") throw error;
          // A peer cancelled the job immediately before the atomic commit.
          delete job.result;
          delete job.receipt;
          job.status = "interrupted";
          job.events.at(-1).text = job.status;
          save();
        }
      } finally {
        this.#running.delete(job.jobId);
      }
    }
  }

  async poll({ jobId, after = 0, waitMs = 0, part }, signal, progress) {
    let cursor = after;
    if (!this.#running.has(jobId)) this.store.reconcile();
    const deadline = Date.now() + waitMs;
    for (;;) {
      signal.throwIfAborted();
      const local = this.#running.get(jobId);
      const job = local?.job ?? this.store.get(jobId);
      const state = snapshot(job, after, part);
      state.steerable = job.status === "running" && !!local?.ctx.steer;
      for (const event of state.events) {
        if (event.cursor > cursor) progress?.(event);
        cursor = event.cursor;
      }
      const remaining = deadline - Date.now();
      if (!active(job) || remaining <= 0) return state;
      await sleep(Math.min(100, remaining), undefined, { signal });
    }
  }

  async steer({ jobId, message }) {
    const task = this.#running.get(jobId);
    if (!task?.ctx.steer || task.job.status !== "running") throw new Error("No steerable turn on this connection");
    await task.ctx.steer(message);
    return { jobId, accepted: true };
  }

  interrupt(jobId) {
    this.store.cancel(jobId);
    const local = this.#running.get(jobId);
    local?.ctx.cancel();
    return snapshot(local?.job ?? this.store.get(jobId));
  }

  async close() {
    this.#closing = true;
    const tasks = [...this.#running.values()];
    for (const task of tasks) task.ctx.cancel();
    await Promise.all(tasks.map(task => task.done));
  }
}
