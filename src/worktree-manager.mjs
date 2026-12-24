import { mkdir, realpath } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { runGitCommand, MAX_GIT_OUTPUT_BYTES, GIT_COMMAND_TIMEOUT_MS } from "./git-command.mjs";

export class WorktreeManagerError extends Error {
  constructor(message, options = {}) {
    super(message, options.cause ? { cause: options.cause } : undefined);
    this.name = "WorktreeManagerError";
    this.code = options.code || "worktree_failed";
    // A timed-out Git process is killed, but killing it never proves what it
    // had already written. Callers must treat this as ambiguous, not as
    // evidence that the command had no effect.
    this.sideEffectsUnproven = options.sideEffectsUnproven === true;
    // True only when the exact Git child was observed to close after we asked
    // it to die and any launched taskkill helper also proved its own close.
    // Never implied by a timeout alone.
    this.terminationProven = options.terminationProven === true;
    // Where a partially or fully created worktree may have been left. Nothing
    // here ever deletes one, so a failure that omits the location is not an
    // actionable diagnostic.
    if (typeof options.worktreeRoot === "string") this.worktreeRoot = options.worktreeRoot;
  }
}
export async function runGit(
  args,
  {
    maxOutputBytes = MAX_GIT_OUTPUT_BYTES,
    timeoutMs = GIT_COMMAND_TIMEOUT_MS,
    enableLongPaths = false,
    ...options
  } = {}
) {
  try {
    const result = await runGitCommand(args, { enableLongPaths, ...options, maxOutputBytes, timeoutMs });
    return Object.freeze({ stdout: result.stdout, stderr: result.stderr });
  } catch (error) {
    throw asWorktreeManagerError(error);
  }
}

const GIT_ERROR_CODES = Object.freeze({
  supervised_process_timeout: "worktree_git_timeout",
  supervised_process_output_overflow: "worktree_git_output_overflow",
  supervised_process_spawn_failed: "worktree_git_spawn_failed",
  supervised_process_timeout_invalid: "worktree_git_timeout_invalid",
  supervised_process_output_limit_invalid: "worktree_git_output_limit_invalid",
  supervised_process_failed: "worktree_git_failed"
});

function asWorktreeManagerError(error) {
  if (error instanceof WorktreeManagerError) return error;
  const code = GIT_ERROR_CODES[error?.code] || "worktree_git_failed";
  return new WorktreeManagerError(error?.message || "Git worktree command failed.", {
    code,
    cause: error,
    sideEffectsUnproven: error?.sideEffectsUnproven === true,
    terminationProven: error?.terminationProven === true
  });
}

// All linked worktrees share the same custody key.
export async function repository(cwd, abortSignal) {
  const git = args => runGit(args, { cwd, abortSignal, disableHooks: true });
  const common = await git(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const top = await git(["rev-parse", "--show-toplevel"]);
  const key = await realpath(common.stdout);
  const root = await realpath(top.stdout);
  return { key: process.platform === "win32" ? key.toLowerCase() : key, root };
}

export async function prepareWorktree(job, repo, home, signal, save, checkpoint) {
  if (!job.worktreeRoot) {
    const base = await runGit(["rev-parse", "--verify", "HEAD^{commit}"], { cwd: repo.root, abortSignal: signal });
    if (!/^[a-f0-9]{40,64}$/.test(base.stdout)) throw new Error("Expected a Git commit");
    job.baseCommit = base.stdout;
    job.worktreeRoot = join(home, "worktrees", job.jobId);
    checkpoint();
    await mkdir(join(home, "worktrees"), { recursive: true, mode: 0o700 });
    save();
    checkpoint();
    await runGit(["worktree", "add", "--detach", job.worktreeRoot, job.baseCommit], {
      cwd: repo.root, abortSignal: signal, disableHooks: true, enableLongPaths: true
    });
  }
  const actual = await repository(job.worktreeRoot, signal);
  if (actual.key !== repo.key || relative(actual.root, job.worktreeRoot) || actual.root === repo.root) {
    throw new Error("Invalid or replaced worktree");
  }
  const dir = await realpath(resolve(actual.root, relative(repo.root, job.cwd)));
  if ((await repository(dir, signal)).root !== actual.root) throw new Error("Worktree path escaped its repository");
  return dir;
}
