import assert from "node:assert/strict";
import { countTokens, render } from "../src/context.mjs";

const base = {
  jobId: "bc7dcfde-957d-4826-b6f0-66f78592e388", provider: "claude", transport: "cli",
  cwd: "/home/ana/proyecto", effectiveCwd: "/home/ana/proyecto", access: "read-only",
  sessionId: "85219b19-dd27-41e7-b1b6-d77f63d2f842", status: "completed", steerable: false,
  startedAt: "2026-12-24T00:00:00.000Z", finishedAt: "2026-12-24T00:00:03.000Z"
};
const finding = i => "P1 src/queue.ts:" + i + " Al cancelar el turno, el proceso conserva el bloqueo. " +
  "Reproduce iniciando dos trabajos para el mismo repositorio.\n";
const rows = [];
for (const n of [1, 12, 70]) {
  const events = Array.from({ length: Math.min(n, 32) }, (_, i) => ({ cursor: i + 1, type: "message", text: finding(i + 1) }));
  const result = Array.from({ length: n }, (_, i) => finding(i + 1)).join("");
  const data = { ...base, result, events, cursor: events.length };
  const verbose = render(data, { view: "full" });
  const compact = render(data);
  const tokens = value => countTokens(JSON.stringify(value));
  const full = tokens(verbose);
  const first = tokens(compact);
  let offset = 0, recovered = "", pages = 0, all = 0;
  do {
    const reply = render(data, { offset });
    all += tokens(reply);
    assert.ok(countTokens(reply.content[0].text) <= 1024);
    recovered += reply.content[0].text;
    offset = JSON.parse(reply.content[1].text).nextOffset;
    pages++;
  } while (offset !== undefined);
  assert.equal(recovered, result);
  assert.ok(all < full);
  rows.push({ findings: n, full, first, pages, all, reduction: Math.round((1 - all / full) * 100) + "%" });
}
console.table(rows);
