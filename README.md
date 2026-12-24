# Agents Muejeje

Agents Muejeje is a local MCP plugin for Codex and Claude Code. A host sends
a goal to a native CLI, receives its reply and can resume the same session.
For code reviews, the plugin records which Git changes accompanied the request
and checks whether they still match when you retrieve the receipt.

Codex delegates to Claude by default. Claude Code delegates to Codex.
You can select the provider, model and reasoning effort per request.
The provider chooses how to carry out the task within the granted permissions.

## Install

Use Node.js 22.13 or later and sign in to the native CLIs you plan to use.
Git is required for edits and reviews. For a source checkout, run
`npm ci --omit=optional` to populate the plugin directory. A prepared ZIP
already contains its runtime dependencies. Run the following commands from
the directory containing `marketplace/`.

### Codex

```sh
codex plugin marketplace add ./marketplace
codex plugin add agents-muejeje@muejeje
codex mcp list
```

Check that `muejeje` is enabled, then start a new session. To update,
prepare the new package and repeat the plugin add command. To uninstall,
run `codex plugin remove agents-muejeje@muejeje`.

### Claude Code

Load the plugin for a single session.

```sh
claude --plugin-dir ./marketplace/plugins/agents-muejeje
```

## Review a change

Suppose a branch changes how a service handles cancellation. In Codex,
you could ask the following.

> Ask Claude to review this branch against refs/heads/main. Check whether
> a cancelled request can still write to the database. Show me Claude's
> answer and verify the review receipt.

The equivalent `delegate` arguments are shown below. Replace the directory
and target with those of your repository.

```json
{
  "cwd": "/home/alex/service",
  "provider": "claude",
  "goal": "Can a cancelled request still write to the database? Cite the relevant lines.",
  "review": true,
  "targetRef": "refs/heads/main"
}
```

1. The plugin sends the committed patch since the merge base, staged and
   unstaged patches, and changed paths across the repository. Untracked
   files are listed by name. Review evidence is limited to 32 KiB.
2. The host receives Claude's text and a `jobId`. If the turn is still
   running, use `poll` with that ID. The default page contains up to 1,024
   tokens of reply text. Use `nextOffset` to continue or `match` to find
   a passage.
3. Call `verify_review` with the same `jobId`. A `fresh` result means the
   current Git state and evidence match the receipt. You still need to
   evaluate the findings and run the tests.

For two independent reviews, `compare` sends the same evidence to both
providers. It uses two turns. You can read each original report separately.

## Permissions and data

Access defaults to read-only. Authorized edits run in a detached Git worktree
created from HEAD. The plugin leaves integration and cleanup to you.
Processes sharing one SQLite database exclude concurrent writers and
receipt-backed reviews in the same repository.

Use trusted projects. Native tools and hooks can run code. A worktree does
not isolate the operating system. Providers can receive project data, and
the local database stores replies and events in plaintext.

The [MCP reference](docs/reference.md) covers provider selection, background
jobs, cancellation, review scope, context limits and recovery.

## Verification

From a prepared source checkout, run `npm run ci` for source checks and
tests with simulated providers. Run `npm run bench:context` to measure the
serialized replies and verify that all pages reconstruct the original text.
`npm run diagnose` checks local CLI versions and sign-in status without a
model turn.

The [engineering review](docs/quality.md) records the failure cases, tests,
open checks and release procedure. The current package metadata is
`0.5.0`.
