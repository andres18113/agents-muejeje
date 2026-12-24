# Engineering review

This review compares the refactor at `3ab68f0` with the engineering controls
recorded at `6388cf6`. An independent adversarial review reproduced six defects. The reviewer
retested each one after the fixes and reported **PASS** for the revised
code. This record describes a pre-commit assessment. Check the CI results
for the exact pushed commit before considering a release.

## Findings and regression coverage

Severity reflects the consequence of a failure. High means the defect could
invalidate review evidence, allow conflicting writes or target the wrong
process. Medium means it could prevent a reproducible installation, test or
release. Test paths are relative to the source checkout.

| Priority | Failure observed or found by inspection | Control and regression evidence |
| --- | --- | --- |
| High | A reviewer could receive a goal without the actual diff. A read-only file search cannot reconstruct deleted lines. | Both providers receive one set of patches and paths. `tests/native-plugin.test.mjs` checks a committed removal, the index, the working tree, untracked paths and movement of the target ref. |
| High | An empty change set or a whitespace-only reply could produce a receipt. | The engine refuses both. It also rejects oversized evidence without sending a partial patch. The native plugin tests check dispatch and receipt absence. |
| High | A peer could commit cancellation after the final check and before publication. A late save could reopen a completed job. | SQLite checks ownership, active state and cancellation in the same write as the result and receipt. `tests/store.test.mjs` interleaves independent connections and stale writes. |
| High | A failed SDK stream or an unconfirmed Git stop could release write custody. | The job remains orphaned until explicit recovery. The native plugin tests inject malformed SDK output. Store tests separate ambiguous termination from confirmed cancellation. |
| High | The native Windows runner invoked a tree kill by PID and could finish before the helper closed. | The supervisor compares process start identity immediately before a tree kill. `tests/supervised-process.test.mjs` simulates a reused PID and delayed helper closure. Native Windows tests exercise process identity. The delayed helper and PID reuse cases use controlled fixtures. |
| Medium | Two tests deleted their SQLite directory while a second host still had it open. | All clients sharing a directory close before removal. The restart and cross-process tests cover both cases. Both tests passed on native Windows. |
| Medium | After the documented install, npm selected a local Codex shim whose optional platform binary was absent. | `tests/process.test.mjs` checks the child search path. Run `npm run diagnose` to check the installed CLIs. |
| Medium | CI could miss version drift, reused tags and stale generated modules. | `scripts/release.mjs` compares package, lockfile, source, documentation and plugin versions, local tags and prepared modules. `tests/release.test.mjs` exercises mismatches. CI fetches full history. |

The [baseline Windows job](https://github.com/andres18113/agents-muejeje/actions/runs/51612080580/job/159526579552)
reported two `EBUSY` failures unlinking `jobs.sqlite` before cancellation.
The [Ubuntu job](https://github.com/andres18113/agents-muejeje/actions/runs/51612080580/job/159526580032)
passed on that same commit. Those jobs describe the baseline only.

## Independent review

The reviewer used a separate provider fixture, disposable Git repositories
and independent SQLite connections. The regressions below run without model
access. The first five are covered by `tests/native-plugin.test.mjs`.

| Reproduction | Required result after the fix |
| --- | --- |
| Cancel from a second client while Codex is starting a thread. | Check persisted cancellation again before dispatch. No `turn/start` or file edit occurs. |
| Complete an App Server review with only commentary or partial output. | Refuse the receipt, including when progress appears in the terminal event. |
| Emit only progress on the SDK stream. | Apply the same final answer rule to both transports. Older providers may omit the phase. |
| End a new SDK review without identifying its thread. | Fail the review before publication. |
| Admit a writer during receipt verification. | Report `indeterminate` even when that writer finishes before verification returns. Recheck ownership and the most recent repository admission. |
| Alter only the prepared SDK dependency. | Reject packaging before opening the ZIP. `tests/test_packaging.py` checks a valid build and the altered copy. |

Cancellation is cooperative. A dispatch check cannot withdraw an action
already delivered to a provider. The publication check is atomic with the
SQLite write and applies even when cancellation races the last dispatch.

## Local evidence

| Environment | Node.js | Tests passed | Skipped | Failures |
| --- | --- | ---: | ---: | ---: |
| Linux | 24.24.0 | 280 | 3 Windows process checks | 0 |
| Windows | 26.15.0 | 282 | 1 POSIX pathname check | 0 |

The Node.js suite is shown above. The Python tests separately cover
packaging and the host fixture. Windows ran on a
byte-checked copy of the source with Git for Windows 2.56.1.windows.2.
CI uses Node.js 24 on both runners.

During early Windows host checks, delegated Codex processes used the
default Windows profile. Seven sessions with synthetic inputs ran outside
the simulator. These runs are excluded from the acceptance evidence. The
revised harness verifies a unique profile marker and requires a response
generated by the loopback server. The independent reviewer checked the
updated isolation and response checks separately.

The corrected host checks passed on Linux and Windows using Codex CLI
0.180.0 and Claude Code 2.1.358. Both hosts discovered the disposable
profile. All three transports returned distinct loopback replies and resumed
the same session. The joint review reported both priorities and detected
a later edit. Claude Code received a Codex reply and its job ID.

The context benchmark counts serialized MCP JSON using `o200k_base`. The
fixture reconstructs the original text from every compact page and checks
the 1,024-token text limit per page. JSON metadata adds tokens beyond that
limit. These counts measure synthetic replies, without inference or billing.

| Findings | Full view | First compact page | All compact pages | Page count |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 410 | 117 | 117 | 1 |
| 12 | 1,554 | 458 | 458 | 1 |
| 70 | 5,990 | 1,114 | 2,438 | 3 |

## Scope and residual risks

- One SQLite row holds the job result and receipt. Verification addresses
  one job explicitly. A v1 receipt remains readable and returns
  `indeterminate`. Earlier file-based stores are outside this design.
- Review evidence is repository-wide. The before and after snapshots can
  miss changes made and reverted between observations. Local hashes cannot
  establish who authored an answer. See [receipt scope](reference.md#what-a-receipt-covers).
- The database serializes participating writers and reviews. Another
  database, an external tool or an escaped descendant can bypass that
  coordination. After a crash, confirm termination before manual recovery.
  A reused owner PID can delay detection. There is no automatic orphan release.
- The Windows identity check and the operating system's PID-based kill are
  separate operations. An exact child close cannot prove that every descendant
  stopped. The SDK supplies stream completion and no direct process handle.
- The job timeout requests cancellation. It does not prove that pending I/O
  or a termination helper will finish within a fixed time. A failed final
  database write can leave custody held until the owner exits and recovery
  is performed.
- Native permissions replace the old role-specific shell policy. Review
  project hooks, extensions and provider settings before granting writes.
  Use an isolated environment when operating system containment is required.

## Reproduce the checks

Use a clean checkout with Git history and tags, Node.js 24 and Python 3.10 or later.
Record the commit, operating system, tool versions, exit codes, skipped tests
and failures. On Windows use `npm.cmd` and the available Python launcher.

```sh
git status --short
git rev-parse HEAD
npm ci --omit=optional
npm run check:text
npm run check
npm test
npm run ci
git diff --check
npm run bench:context
npm run diagnose
python3 -B -m unittest discover -s tests -p "test_*.py"
python3 scripts/package-plugin.py --output-dir dist/verification
```

The CI matrix runs offline provider fixtures on Ubuntu and Windows after
dependency installation. `diagnose` is a separate workstation check for
CLI version and login. It does not prove model access or tool compatibility.
Run `npm run prepare` after source changes before testing the packaged copy.

For host acceptance, extract the ZIP outside the checkout. Use the native
Codex and Claude Code executables on PATH. The fixture validates the original
Claude manifest and copies the marketplace into a temporary directory.
It adds a Node preload to both test manifests so that MCP subprocesses
receive temporary profiles, dummy keys and local endpoints even when hosts
filter environment variables. The plugin implementation stays unchanged.

```sh
python3 scripts/verify-hosts.py /path/to/extracted/marketplace --preflight
python3 scripts/verify-hosts.py /path/to/extracted/marketplace
```

The first command checks discovery and profile isolation without starting a
delegated turn. The second repeats those checks and exercises both directions.
The fixture uses loopback endpoints. It does not provide an OS network sandbox.
Use a clean machine or an isolated account without production credentials for
acceptance. Retain the transcript with secrets removed.

1. Validate the Claude plugin with `claude plugin validate --strict` and
   its directory path. Install the extracted marketplace in Codex. Confirm
   all eight tools are visible. Query the model catalog and available skills.
2. Start and resume a turn through the Claude CLI, Codex App Server and
   Codex SDK. Check the exact response text and stable session ID.
3. In a disposable Git repository, change a file. Return different priorities
   for the same finding from the two model fixtures. Verify both priorities
   survive comparison and the receipt is fresh. Edit the file and verify
   the receipt becomes stale.
4. Load the plugin in Claude Code, request a Codex delegation and check that
   the host receives the answer and job ID. Do not use real credentials for
   fixture runs. A live provider assessment requires separate authorization.

## Integration and release

1. Review the final diff and classify each finding. Fix blocking issues,
   rerun the affected tests and repeat the complete checks. Record any
   untested platform or externally required check as open.
2. Review the exact integration commit against an explicit target. Preserve
   the original review as historical evidence only for a fast-forward to
   that same SHA. A merge, squash, rebase, cherry-pick or conflict resolution
   requires fresh evidence for the resulting commit. Verify the target tree
   and run its checks before accepting it.
3. Only after acceptance, update version metadata together and repeat the
   checks for the candidate. Check both CI jobs on that commit, inspect the
   ZIP contents and run the host checks against that archive. A green
   fixture suite alone cannot authorize publication.
4. For an authorized release, verify a clean tree and current tags. Create
   an annotated `vX.Y.Z` on the candidate commit. Check
   `git describe --tags --exact-match HEAD` and rerun `npm test`. Stop on
   mismatched versions or an existing tag on another commit. Never move
   an existing release tag.
