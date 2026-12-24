import assert from "node:assert/strict";
import { test } from "node:test";
import { countTokens, page, render } from "../src/context.mjs";
import { consolidate } from "../src/comparison.mjs";

const answer = { status: "completed", jobId: "job", provider: "claude", result: "hello", events: [] };
test("compact text contains a single copy and no private diagnostics", () => {
  const reply = render({ ...answer, cwd: "/private", events: [{ text: "hello" }] });
  assert.equal(JSON.stringify(reply).split("hello").length, 2);
  assert.ok(!JSON.stringify(reply).includes("private"));
  assert.equal(reply.content[0].text, "hello");
  assert.equal(render(answer, { view: "full" }).structuredContent.result, "hello");
  assert.ok(!JSON.stringify(render(answer, { view: "status" })).includes("hello"));
});

test("o200k_base budget holds after joining blocks and reconstructs Unicode content exactly", () => {
  for (const text of ["abc ".repeat(1300), "🔆\u4e2d\u6587 🛠️ Test lines\n".repeat(150),
    "<|endoftext|>\n".repeat(100), "this_is_some_source.code".repeat(170)]) {
    for (const budget of [64, 128, 512, 1024]) {
      let restored = "";
      let offset = 0;
      do {
        const { result, nextOffset } = page(text, offset, budget);
        assert.ok(countTokens(result) <= budget);
        assert.ok(result.length && result.isWellFormed());
        restored += result;
        offset = nextOffset;
      } while (offset !== undefined);
      assert.equal(restored, text);
    }
  }
  assert.throws(() => page("🐈", 1), /offset/);
});

test("a literal match goes directly to nearby evidence", () => {
  const data = { ...answer, result: "x".repeat(4000) + "\n[a+b] proof" };
  const reply = render(data, { match: "[a+b]", maxTokens: 64 });
  assert.equal(reply.content[0].text, "[a+b] proof");
  assert.equal(JSON.parse(reply.content[1].text).matchOffset, 4001);
  assert.equal(JSON.parse(render(data, { match: "xyz" }).content[0].text).found, false);
});

test("matching positions alone never imply agreement", () => {
  const issue = (title, severity) => ({ title, severity, file: "./a.ts", line: 1, evidence: "proof" });
  const claude = JSON.stringify({ findings: [issue("Deadlock", "P0"), issue("Timeout", "P1")] });
  const codex = JSON.stringify({ findings: [issue("timeout", "P2"), issue("Race", "P3")] });
  const summary = consolidate({ claude, codex });
  assert.equal(summary.split("\n").length, 3);
  assert.match(summary, /Severity mismatch \[claude P1, codex P2\]/);
  assert.match(summary, /\[claude P0\].*Deadlock/);
  assert.match(summary, /\[codex P3\].*Race/);
  assert.throws(() => consolidate({ claude, codex: "All clear" }), /Invalid review/);
});
