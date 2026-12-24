# MCP reference

## Providers

| `provider` | `transport` | Capabilities |
| --- | --- | --- |
| `claude` | `cli` | [Claude Code](https://code.claude.com/docs/en/cli-reference) uses `--print`, `--output-format stream-json`, and either `--session-id` or `--resume`. Model and effort are optional. |
| `codex` | `app-server` | [App Server](https://developers.openai.com/codex/app-server/) over stdio discovers models, reasoning effort levels, and skills. It starts and resumes threads and supports `turn/steer` and `turn/interrupt`. |
| `codex` | `sdk` | The [official TypeScript SDK](https://developers.openai.com/codex/sdk/) uses `startThread`, `resumeThread`, `runStreamed`, and `AbortSignal` with your local executable. |

App Server is the default Codex transport. Use `requires` to filter adapters
by their registered capabilities. Both `requires: ["steer"]` and
`requireSteer: true` select App Server. If selection or execution fails,
the plugin never forwards your goal to another provider automatically.

## MCP tools

| Tool | Use |
| --- | --- |
| `capabilities` | Call without arguments to list adapters. Supply `cwd` and `check: true` to check installation and local sign-in without running inference or revealing account identifiers. Supply `provider` and `cwd` to query the Claude version or the live Codex catalog via `model/list` and `skills/list`. |
| `delegate` | Requires `goal` and an absolute `cwd`. Options include `provider`, `transport`, `requires`, `access`, `model`, `effort`, `sessionId`, `review`, `targetRef`, `handoff`, and `waitMs`. |
| `compare` | Request simultaneous read-only reviews of the same `cwd` and `goal`. Supply `targetRef` if needed. The `claude` and `codex` objects accept independent model and effort selections. |
| `poll` | Retrieve a job by `jobId`. Pass the last `cursor` as `after` for new events, `waitMs` to wait, or `offset` to continue reading. |
| `jobs` | List the five most recent jobs for the original `cwd`. Set `limit` from 1 to 20. Set `usage: true` for available token counts and costs per job. |
| `steer` | Add a `message` to a `jobId` with `steerable: true` from the connection running it. |
| `interrupt` | Request cancellation by `jobId`, including from another process sharing the local database. Confirm termination with `poll`. |
| `verify_review` | Check a job's receipt, stored reply, and current Git state by `jobId` without spending another turn. Use `full: true` to retrieve the full receipt. |

### Direct and background replies

Example arguments for `delegate`

```json
{
  "goal": "Review the diff and explain how to reproduce each defect.",
  "provider": "claude",
  "cwd": "/home/alex/project",
  "review": true,
  "waitMs": 20000
}
```

By default, `delegate` waits 20 seconds. When the job completes, the first
block, `content[0].text`, contains the native reply or its first page. The
last block contains JSON with the job and session identifiers and, when
more text is available, `nextOffset`. A pending job returns only that last
block.

Set `waitMs: 0` to get a `jobId` immediately. The job continues when the
wait expires. Use `poll` to wait up to 25 seconds per call. A `progressToken`
enables progress notifications. Each job retains its 32 most recent events.
If your cursor falls behind, `missedEvents` flags the gap. Cancelling a
`poll` request leaves the job running. Cancelling the initial `delegate`
request while it waits asks the provider to stop.

To continue a completed turn, call `delegate` again with the same `provider`,
`sessionId`, original `cwd`, and a new goal. Specify permissions on each
turn. Write sessions reuse their worktree. Session history availability
depends on the native CLI.

## Context controls

Choose a `view` for `delegate`, `compare`, and `poll`.

| `view` | What the client receives |
| --- | --- |
| `compact` (default) | One copy of the reply, up to 1,024 tokens, and continuation metadata. Omits event history and the duplicate in `structuredContent`. |
| `status` | Status and identifiers only. The reply stays out of the client's context. |
| `full` | An expanded page with `structuredContent`, events, available usage data, and the receipt. |

Set `maxTokens` from 64 to 8,192 to limit the reply text on each page.
The limit excludes metadata and MCP wrappers. The plugin counts tokens
locally with `o200k_base`. Other tokenizers may give different counts.
Without an explicit limit, the full view allows up to 12,000 UTF-16 code
units per page. Long runs without spaces can produce shorter pages.
Pass each `nextOffset` as the next `offset` to reconstruct the exact text.
The storage limit per reply is one million UTF-16 code units.

To find evidence, pass a case-sensitive literal `match` to `poll`. The
excerpt starts at the beginning of the matching line or shortly before the
match. Pass `matchOffset + 1` as `offset` to find the next occurrence.
If there is no match, the tool returns `found: false`.

```json
{"jobId":"bc7dcfde-957d-4826-b6f0-66f78592e388","match":"timeout","maxTokens":256}
```

Pagination reduces the context the host receives. The provider still
generates the entire answer. The `jobs` tool shows usage reported by each
provider. A missing cost means the cost is unknown.

## Joint review

Example arguments for `compare`

```json
{
  "cwd": "/home/alex/project",
  "goal": "Check whether cancelling an operation can cause data loss.",
  "claude": {"model": "sonnet", "effort": "high"},
  "codex": {"effort": "high"},
  "maxTokens": 512
}
```

`compare` sends the goal to both providers and uses two turns. The Claude
CLI and Codex App Server examine the same working tree while the plugin
holds one exclusive review reservation. Each reviewer receives a short
output format and can report up to 50 findings. The plugin groups findings
only when the file, line, and normalized title match. The summary sorts
findings by severity and highlights priority differences. A text match
alone cannot establish that the diagnoses are equivalent.

Read the original evidence with `poll` using `part: "claude"` or
`part: "codex"` and an optional `match`. The receipt binds both reports.
If a provider fails, the working tree changes, or a report has an invalid
format, the plugin withholds the receipt. Available reports remain
accessible for inspection.

## Explicit handoff between providers

Example arguments for `delegate`

```json
{
  "provider": "codex",
  "cwd": "/home/alex/project",
  "goal": "Check the explanation against the repository's tests.",
  "handoff": {"jobId": "bc7dcfde-957d-4826-b6f0-66f78592e388", "maxTokens": 512}
}
```

Use `handoff` only when you have permission to share the excerpt with the
recipient. It requires a completed job from the same directory and an
explicit recipient provider. The plugin marks the excerpt as untrusted
data and excludes the source job's history, events, and credentials.
The reply itself may contain sensitive information. Use `handoff.offset`
to select the starting point. The `source.nextOffset` field indicates
whether more text remains.

## Permissions, custody, and review

- Use trusted local projects and configurations. The selected provider can
  receive your goal and the files it reads. Native tools, extensions, and
  hooks can run code.
- The default access mode is `read-only`. Codex requests that sandbox with
  `approvalPolicy: never`. Claude uses `plan` mode and limits its tools to
  `Read`, `Glob`, and `Grep`.
- `workspace-write` creates a detached worktree from HEAD. Pending local
  changes stay in the original working tree. The job records `worktreeRoot`,
  `baseCommit`, and `effectiveCwd`. Use `view: "full"` to retrieve all three.
  Claude uses `acceptEdits` with its native skills and subagents.
  `--permission-prompts none` denies actions that require approval.
  Claude's permission mode does not provide operating system isolation.
- The plugin disables itself in child Codex instances, restricts external
  MCP servers in Claude, and withholds tools when it detects the child
  process marker. These controls limit delegation cycles.
- A unique SQLite index prevents overlapping writers and receipt-backed
  reviews in the same Git repository, including linked worktrees, for
  processes sharing the database. External editors and separate installations
  can still modify files.
- You decide when to integrate changes and remove the worktree. Cancelling
  a task preserves changes already written.

## What a receipt covers

Use `review: true` with read-only access or use `compare`. The review covers
the Git repository containing `cwd`, even when that directory is below the
repository root. For a delegated edit, review the returned `worktreeRoot`.

The plugin sends the following evidence to each selected provider.

- The Git identifiers and a list of changed paths, including untracked paths.
- With a `targetRef` under `refs/heads/` or `refs/remotes/`, the committed
  patch from the merge base to HEAD. Without a target, committed
  changes are outside the comparison.
- The staged and unstaged patches. Git can describe binary changes without
  including their bytes. The plugin omits ignored files and leaves untracked
  file contents for native file tools to inspect.

The goal and evidence can contain sensitive data. Confirm the full scope
before sending a review. The evidence block must fit in 32 KiB and patches
must decode as UTF-8. Empty comparisons, unresolved targets, ambiguous
snapshots and oversized evidence fail before model dispatch. Narrow the
changes or request an ordinary task without a receipt.

The plugin compares snapshots and the rendered evidence before and after
the turn. A v2 receipt records the job, provider, transport, session,
requested model and effort, repository, directory, target, Git identifiers
and digests of the initial goal, evidence and reply. It does not attest to
later steering, which files the model read or the quality of the answer.
The SHA-256 digests detect inconsistencies. The local receipt is unsigned.

| `verify_review` result | Action |
| --- | --- |
| `fresh` | Inspect the findings and run the project checks. The observed state still matches. |
| `stale` | Review the current changes again. |
| `indeterminate` | Resolve the observation failure or rerun a review that used v1 receipts. |
| Integrity error | Treat the stored result as unverified and investigate the local database. |

A commit changes the subject of an uncommitted review. After integration,
check the exact target commit, including its tests and the review scope.
See the [integration procedure](quality.md#integration-and-release).

## Persistence and recovery

The SQLite database `jobs.sqlite` stores metadata, abbreviated events,
replies, and receipts in plaintext. The plugin first checks `MUEJEJE_HOME`,
then Codex's `PLUGIN_DATA`, then `$XDG_STATE_HOME/agents-muejeje` or
`~/.local/state/agents-muejeje`. Keep this directory outside the repository.
Worktrees live in its `worktrees` subdirectory. There is no automatic
cleanup. Hosts can use different locations. Shared custody and handoffs
by job ID require the same local database.

Each MCP process supports four concurrent turns of up to 30 minutes each.
Jobs run while the server stays open. On shutdown, it requests cancellation.
The timeout starts after admission and does not bound shutdown time.
Completed results survive restarts. If the coordinator disappears or a
writer ends without adequate termination evidence, the `orphaned` state
preserves custody. The SDK does not expose a child handle to this plugin.
A broken SDK write stream can therefore require manual recovery. Confirm that the agent and its child
processes have stopped before recovering a job. In a source checkout, set
`MUEJEJE_HOME` to the directory containing the affected database and run
`npm run recover -- JOB_ID --confirmed-stopped`.

## Development

`src/index.mjs` is the single MCP entry point. `src/delegate-agent.mjs`
coordinates the job lifecycle. `src/provider-registry.mjs` selects an
adapter from `src/providers/`.

- `npm start` serves MCP over stdio.
- `npm run ci` checks source files and runs the test suite without accounts
  or live model calls.
- `npm run bench:context` compares token counts for serialized MCP JSON in
  both views using synthetic responses and checks for lossless recovery.
- `npm run prepare` refreshes the plugin's copy of the source and dependencies.
- `python3 scripts/package-plugin.py` builds the installable ZIP in `dist/`.
