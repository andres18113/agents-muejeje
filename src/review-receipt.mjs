import { canonicalJson, sha256Hex } from "./canonical-json.mjs";
import { collectChangeSet } from "./changeset/collector.mjs";
import { reviewTargetSpec } from "./changeset/target.mjs";
import { repository } from "./worktree-manager.mjs";

const digest = value => sha256Hex(canonicalJson(value));

export async function capture(job, store, signal, held = true) {
  const key = job.repository;
  const cwd = job.effectiveCwd;
  if ((await repository(cwd, signal)).key !== key) throw new Error("Review repository changed");
  const snapshot = await collectChangeSet({
    effectiveCwd: cwd, rootSource: "git-boundary", canonicalRepositoryKey: key,
    targetSpec: job.targetRef ? reviewTargetSpec({ ref: job.targetRef, source: "request" }) : undefined,
    custodyExpectation: held ? { mode: "exclusive-held", executionId: job.jobId } : { mode: "observational" }
  }, { readOwnership: key => store.ownership(key), abortSignal: signal });
  if (snapshot.status !== "exact") throw new Error("Cannot bind review: " + snapshot.reasons[0].code);
  if (job.targetRef && snapshot.descriptor.target.resolution !== "resolved") {
    throw new Error("Cannot resolve review target");
  }
  if (held && store.ownership(key)?.executionId !== job.jobId) throw new Error("Lost review custody");
  return snapshot.changeSetId;
}

// Usage is mutable operational data and may contain fractional USD amounts.
// Only bind identity, selectors and hashes of the two native replies.
function reviewerEvidence(job) {
  return Object.fromEntries(["claude", "codex"].map(name => {
    const { transport, model, effort, sessionId } = job.reviews[name];
    return [name, { transport, model: model ?? null, effort: effort ?? null, sessionId,
      resultSha256: sha256Hex(job.parts[name]) }];
  }));
}

export function makeReceipt(job, changeSetId, goal) {
  const body = {
    schema: "agents-muejeje/review-receipt/v1", jobId: job.jobId,
    provider: job.provider, transport: job.transport, sessionId: job.sessionId ?? null,
    ...(job.reviews ? { reviews: reviewerEvidence(job) } : {}),
    model: job.model ?? null, effort: job.effort ?? null,
    repository: job.repository, cwd: job.effectiveCwd, targetRef: job.targetRef ?? null,
    changeSetId, goalSha256: sha256Hex(goal), resultSha256: sha256Hex(job.result),
    completedAt: new Date().toISOString()
  };
  return { ...body, reviewId: "rr1:" + digest(body) };
}

export async function verifyReview(store, jobId, signal) {
  const job = store.get(jobId);
  if (!job.receipt || job.status !== "completed") throw new Error("Job has no completed review receipt");
  const { reviewId, ...body } = job.receipt;
  if (reviewId !== "rr1:" + digest(body) || body.jobId !== jobId ||
      body.provider !== job.provider || body.repository !== job.repository ||
      body.transport !== job.transport || body.sessionId !== (job.sessionId ?? null) ||
      body.effort !== (job.effort ?? null) || body.model !== (job.model ?? null) ||
      body.cwd !== job.effectiveCwd || body.targetRef !== (job.targetRef ?? null) ||
      (job.provider === "comparison" && digest(body.reviews) !== digest(reviewerEvidence(job))) ||
      body.resultSha256 !== sha256Hex(job.result)) throw new Error("Review receipt integrity check failed");
  try {
    const current = await capture(job, store, signal, false);
    const verdict = current === body.changeSetId ? "fresh" : "stale";
    return { verdict, receipt: job.receipt, current };
  } catch (error) {
    return { verdict: "indeterminate", reviewId, reason: error.message };
  }
}
