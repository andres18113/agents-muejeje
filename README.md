# Agents Muejeje

Agents Muejeje is a local plugin for Codex and Claude Code. Delegate a task to
the other agent, compare independent reviews, or retrieve a specific passage
from a long answer. The plugin sends your goal without adding a role or
personality prompt. Each provider chooses its own workflow within the
permissions you grant.

## Installation

You need Node.js 22.13 or later. Put the native CLIs you plan to use on your
`PATH` and sign in to each one. Git is required for edits and review receipts.
We tested Codex 0.180.0 and Claude Code 2.1.358.

If you downloaded the ZIP, extract it. If you cloned the repository, run
`npm ci --omit=optional` to prepare the plugin. Run the commands below from
the directory that contains `marketplace/`.

### Codex

```sh
codex plugin marketplace add ./marketplace
codex plugin add agents-muejeje@muejeje
codex mcp list
```

Check that `muejeje` is enabled, then open a new Codex session. The plugin
uses your local CLIs and leaves your profiles, startup scripts, and models
unchanged.

To update, prepare the new package and run
`codex plugin add agents-muejeje@muejeje` again. To uninstall, run
`codex plugin remove agents-muejeje@muejeje`.

### Claude Code

Load the same plugin directory for one session without editing the project
configuration.

```sh
claude --plugin-dir ./marketplace/plugins/agents-muejeje
```

The optional `muejeje` skill explains how to request reviews, delegate work,
and recover jobs. The MCP server also works on its own. If you omit the
provider, Claude Code delegates to Codex and Codex delegates to Claude.

## Example requests

> Ask Claude to review the diff and issue a receipt. Show me Claude's exact
> response first, then give me your assessment of the findings.

> Ask Claude to implement input validation in a worktree. While it works,
> check which Codex models are available. Once Claude finishes, have Codex
> review the returned worktree and issue a receipt. Leave the changes unmerged.

> Use compare to have Claude and Codex review this change. Verify critical
> findings against the source and show me where the reviewers disagree.
> Retrieve only the evidence you need.

> Find the latest job for this project. Search its reply for "timeout" and
> show me up to 300 tokens around the match.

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
| `full` | An expanded page with `structuredContent`, events, available usage data, and the receipt for clients that need the 0.4 response format. |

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

### Joint review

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

### Explicit handoff between providers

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
- `review: true` requires read-only access. To review an implementation, pass
  the returned `worktreeRoot` as `cwd`. For `targetRef`, use a fully qualified
  reference such as `refs/heads/main` and describe the comparison in your
  goal. The engine compares Git fingerprints before and after the review,
  including unstaged changes and untracked files. It excludes ignored
  files. A mismatch or an inconclusive check prevents receipt issuance.
- The receipt binds the provider, session, requested model and effort,
  initial goal, change set, and reply using SHA-256 digests. A `fresh`
  verdict means the fingerprint matches. It does not imply approval or
  guarantee the absence of defects. A `stale` verdict indicates changes.
  An `indeterminate` verdict means verification was inconclusive. Receipts
  are unsigned local evidence.
- You decide when to integrate changes and remove the worktree. Cancelling
  a task preserves changes already written.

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
Completed results survive restarts. If the coordinator disappears, the
`orphaned` state preserves custody. Confirm that the agent and its child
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
