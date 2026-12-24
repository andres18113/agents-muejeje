import { isFullyQualifiedRef } from "../git-ref-name.mjs";

/**
 * The review target: durable intent, and the live observation of it.
 *
 * These are deliberately two things.
 *
 * ReviewTargetSpec is what was asked for. It is stable, it is recorded on the
 * ownership record and on the receipt, and it never changes during a review.
 *
 * ReviewTargetContext is what the repository actually says right now. It is
 * resolved independently for every single collection, which is precisely what
 * lets a target ref that moves between BEFORE and AFTER unbind a review, and a
 * target ref that moves after a receipt make that receipt stale.
 *
 * Nothing here infers a target. No @{upstream}, no origin/HEAD, no origin/main,
 * no reading branch.upstream out of the status header. An absent target is
 * recorded as an absent target, because inventing one would manufacture an
 * identity the repository never asserted.
 */

export const TARGET_SPEC_SOURCES = Object.freeze(["unspecified", "request", "worktree-metadata"]);
export const TARGET_RESOLUTIONS = Object.freeze(["none", "resolved", "unresolved"]);

export const NO_REVIEW_TARGET = Object.freeze({
  kind: "none",
  ref: null,
  source: "unspecified"
});

export function reviewTargetSpec({ ref, source } = {}) {
  if (ref === undefined || ref === null) {
    if (source !== undefined && source !== "unspecified") {
      throw new Error("A review target source requires a ref.");
    }
    return NO_REVIEW_TARGET;
  }
  if (!isFullyQualifiedRef(ref)) {
    throw new Error("A review target must be a fully-qualified ref under refs/heads/ or refs/remotes/.");
  }
  if (!TARGET_SPEC_SOURCES.includes(source) || source === "unspecified") {
    throw new Error("A review target ref requires a concrete provenance.");
  }
  return Object.freeze({ kind: "ref", ref, source });
}

export function validateReviewTargetSpec(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  if (Object.keys(value).sort().join(",") !== "kind,ref,source") return undefined;
  if (value.kind === "none") {
    return value.ref === null && value.source === "unspecified" ? Object.freeze({ ...value }) : undefined;
  }
  if (value.kind !== "ref") return undefined;
  if (!isFullyQualifiedRef(value.ref)) return undefined;
  if (!TARGET_SPEC_SOURCES.includes(value.source) || value.source === "unspecified") return undefined;
  return Object.freeze({ ...value });
}

export function validateReviewTargetContext(value, { objectFormat } = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  if (Object.keys(value).sort().join(",") !== "commit,resolution,spec") return undefined;
  const spec = validateReviewTargetSpec(value.spec);
  if (!spec) return undefined;
  if (!TARGET_RESOLUTIONS.includes(value.resolution)) return undefined;
  if (spec.kind === "none" && value.resolution !== "none") return undefined;
  if (spec.kind === "ref" && value.resolution === "none") return undefined;
  if (value.resolution === "resolved") {
    const width = objectFormat === "sha256" ? 64 : 40;
    if (typeof value.commit !== "string" || !new RegExp("^[0-9a-f]{" + width + "}$", "u").test(value.commit)) {
      return undefined;
    }
  } else if (value.commit !== null) {
    return undefined;
  }
  return Object.freeze({ spec, resolution: value.resolution, commit: value.commit });
}

/**
 * A nonzero exit means the ref genuinely does not resolve, which is an exact
 * fact about the repository and a legitimate part of the change set: deleting
 * the target branch really does change what is being reviewed. A timeout, a
 * spawn failure, or an overflow means we do not know, which is a different
 * thing entirely and must not be recorded as knowledge.
 */
function isDefiniteNonzeroExit(error) {
  return error?.code === "supervised_process_failed" && error?.reason === "nonzero-exit";
}

export async function resolveReviewTargetContext(spec, { cwd, runGit, objectFormat = "sha1" } = {}) {
  const validSpec = validateReviewTargetSpec(spec);
  if (!validSpec) {
    return { status: "indeterminate", reasons: [{ code: "review_target_spec_invalid" }] };
  }

  if (validSpec.kind === "none") {
    return {
      status: "ok",
      context: Object.freeze({ spec: validSpec, resolution: "none", commit: null })
    };
  }

  let stdout;
  try {
    const result = await runGit(
      ["rev-parse", "--verify", "--end-of-options", validSpec.ref + "^{commit}"],
      { cwd }
    );
    stdout = typeof result.stdout === "string" ? result.stdout : result.stdout.toString("utf8");
  } catch (error) {
    if (isDefiniteNonzeroExit(error)) {
      return {
        status: "ok",
        context: Object.freeze({ spec: validSpec, resolution: "unresolved", commit: null })
      };
    }
    return {
      status: "indeterminate",
      reasons: [{
        code: error?.code === "collection_deadline_exceeded"
          ? "collection_deadline_exceeded"
          : error?.code === "supervised_process_timeout"
            ? "git_command_timeout"
            : "git_command_failed",
        detail: "resolving " + validSpec.ref
      }]
    };
  }

  const commit = stdout.trim().toLowerCase();
  const width = objectFormat === "sha256" ? 64 : 40;
  if (!new RegExp("^[0-9a-f]{" + width + "}$", "u").test(commit)) {
    return {
      status: "indeterminate",
      reasons: [{ code: "git_command_failed", detail: "unusable rev-parse output for " + validSpec.ref }]
    };
  }

  return {
    status: "ok",
    context: Object.freeze({ spec: validSpec, resolution: "resolved", commit })
  };
}

/**
 * The stable scope a review is about, independent of any particular repository
 * state. This is what the receipt discovery index is keyed by, so a receipt
 * taken against an older change set can still be found once the repository has
 * moved on.
 */
export function reviewScopeKey({ provider, targetSpec }) {
  const spec = validateReviewTargetSpec(targetSpec) || NO_REVIEW_TARGET;
  return spec.kind === "none"
    ? provider + "\0none"
    : provider + "\0ref\0" + spec.ref;
}
