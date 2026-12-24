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
  job.receipt = makeReceipt(job, "changes", "review");
  store.save({ ...job, result: "replacement" });
  await assert.rejects(verifyReview(store, job.jobId), /integrity/);
});
