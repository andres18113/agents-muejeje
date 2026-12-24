# Agents Muejeje 0.5.0

Base commit `6388cf6`. The working tree has one MCP engine, three native
transports and SQLite custody. This iteration adds compact responses, review
comparison, scoped handoffs, native usage, diagnostics and Claude Code support.
There is no global installation.

Codex App Server discovered eight MCP tools in a clean profile. Claude CLI,
App Server and the SDK completed and resumed turns with local model fixtures.
A dual review preserved a P1/P2 disagreement and returned a fresh receipt.
With Claude as the host, its plugin invoked Codex and received the text and
job handles. Strict plugin validation passed.

The final 0.5.0 build passed 262 tests on Linux, with three Windows-only
checks skipped. The clean ZIP passed Claude's strict plugin validator and
both native host smoke tests with loopback model responses. No live model
billing or Windows execution was tested. On synthetic inputs with 1, 12 and
70 findings, all compact pages together used 117, 458 and 2438 o200k_base
tokens versus 410, 1554 and 5990 in the full serialized MCP result.

Rebuild with `npm ci --omit=optional`, `npm run ci`, `npm run bench:context`
and `python3 scripts/package-plugin.py`. The release archive lives under
`dist/`. The next platform check is the Windows CI job. Nothing was published.
