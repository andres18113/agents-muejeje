# Agents Muejeje 0.5.0 engineering review

The baseline is `3ab68f0`. The goal is to check the native provider refactor
against the engineering controls recorded at `6388cf6`. The package version
is unchanged. No release or tag is proposed.

The [review record](docs/quality.md) maps failures to controls and tests.
The independent reviewer reproduced six defects and confirmed the fixes.
The Linux suite passed 280 tests and skipped three Windows-only checks.
Native Windows passed 282 tests and skipped one POSIX-only check. The
packaging regression passed on both systems.

An early Windows host test used the default Codex profile for seven
delegated sessions. The fixture now pins disposable profiles at MCP startup
and checks a unique skill marker from each host before delegation. The
corrected harness passed independent review, preflight and full loopback
checks on Linux and Windows. Confirm the hosted CI matrix on the exact
integration commit before considering a release.

Keep custody when writer termination is unproven. Recheck review scope and
run the target project's tests before relying on a fresh receipt.
