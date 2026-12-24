import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { JobStore } from "../src/store.mjs";
import { makeReceipt, verifyReview } from "../src/review-receipt.mjs";

async function database(t) {
  const dir = await mkdtemp(join(tmpdir(), "mue-store-"));
  const store = new JobStore(dir);
  t.after(async () => {
    store.close();
    await rm(dir, { recursive: true, force: true });
  });
  return store;
}

test("a dead owner blocks concurrent work until explicit recovery, even after reopening", async t => {
  const store = await database(t);
  const job = { jobId: "one", repository: "repo", status: "running" };
  store.save(job);
  const db = new DatabaseSync(join(store.home, "jobs.sqlite"));
  db.exec("UPDATE jobs SET owner=2147483646");
  db.close();
  const second = new JobStore(store.home);
  try {
    assert.equal(second.get(job.jobId).status, "orphaned");
    assert.throws(() => second.save({ ...job, jobId: "two" }), /custody/);
    second.recover(job.jobId);
    second.save({ ...job, jobId: "two" });
    assert.equal(store.ownership("repo").executionId, "two");
    assert.throws(() => second.recover("two"), /orphaned/);
  } finally { second.close(); }
});

test("a stored reply cannot be swapped into a receipt", async t => {
  const store = await database(t);
  const job = { jobId: "job", provider: "claude", transport: "cli", result: "original",
    repository: "repo", effectiveCwd: "repo", status: "completed", sessionId: "session" };
  job.receipt = makeReceipt(job, { changeSetId: "changes", subject: { sha256: "0".repeat(64) } }, "review");
  store.save({ ...job, result: "replacement" });
  await assert.rejects(verifyReview(store, job.jobId), /integrity/);
});

test("a cancellation committed after the last poll still blocks receipt publication", async t => {
  const store = await database(t);
  const peer = new JobStore(store.home);
  try {
    const job = { jobId: "race", repository: "repo", status: "running", review: true };
    store.save(job);
    assert.equal(store.cancelled(job.jobId), false);
    peer.cancel(job.jobId);
    assert.throws(() => store.save({ ...job, status: "completed", receipt: {}, result: "ok" }),
      { name: "AbortError" });
    assert.equal(peer.get(job.jobId).receipt, undefined);
    assert.equal(peer.ownership("repo").executionId, job.jobId);
    store.save({ ...job, status: "interrupted" });
    assert.equal(peer.ownership("repo"), null);
  } finally { peer.close(); }
});

test("a stale writer cannot reopen or overwrite a finished job", async t => {
  const store = await database(t);
  const job = { jobId: "sealed", repository: "repo", status: "running" };
  store.save(job);
  store.save({ ...job, status: "completed", result: "original" });
  assert.throws(() => store.save(job), /ownership/i);
  assert.throws(() => store.save({ ...job, status: "completed", result: "replacement" }), /ownership/i);
  assert.equal(store.get(job.jobId).result, "original");
});

test("receipts without review evidence can be retrieved but cannot be fresh", async t => {
  const { canonicalJson, sha256Hex } = await import("../src/canonical-json.mjs");
  const store = await database(t);
  const job = { jobId: "job", provider: "claude", transport: "cli", result: "original",
    repository: "repo", effectiveCwd: "repo", status: "completed", sessionId: "session" };
  const { reviewId, subject, ...body } = makeReceipt(job, { changeSetId: "changes", subject: { sha256: "0".repeat(64) } }, "review");
  body.schema = "agents-muejeje/review-receipt/v1";
  job.receipt = { ...body, reviewId: "rr1:" + sha256Hex(canonicalJson(body)) };
  store.save(job);
  assert.equal((await verifyReview(store, job.jobId)).verdict, "indeterminate");
  assert.equal(store.get(job.jobId).result, "original");
});

test("ambiguous Git termination retains custody even when the job was cancelled", async t => {
  const { failureStatus } = await import("../src/delegate-agent.mjs");
  const store = await database(t);
  const error = { sideEffectsUnproven: true, terminationProven: false };
  const stopped = AbortSignal.abort();
  const job = { jobId: "one", repository: "repo", status: "running", access: "workspace-write" };
  store.save(job);
  job.status = failureStatus(job, error, stopped);
  assert.equal(job.status, "orphaned");
  store.save(job);
  assert.throws(() => store.save({ ...job, jobId: "two", status: "running" }), /custody/);
  assert.equal(failureStatus(job, { ...error, terminationProven: true }, stopped), "interrupted");
  store.recover(job.jobId);
  assert.equal(store.ownership("repo")?.executionId, undefined);
});
