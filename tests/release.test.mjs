import assert from "node:assert/strict";
import test from "node:test";
import { VERSION } from "../src/version.mjs";
import { checkReleaseTags, checkVersions } from "../scripts/release.mjs";

test("release versions agree across all distribution surfaces", () => {
  assert.doesNotThrow(() => checkVersions({ package: VERSION, plugin: VERSION }));
  assert.throws(() => checkVersions({ package: VERSION, plugin: "0.0.0" }), /plugin/);
});

test("a release tag cannot claim another version or another commit", () => {
  const tag = "v" + VERSION;
  assert.doesNotThrow(() => checkReleaseTags([], []));
  assert.doesNotThrow(() => checkReleaseTags([tag], [tag]));
  assert.throws(() => checkReleaseTags(["v0.0.0"], []), /HEAD/);
  assert.throws(() => checkReleaseTags([], [tag]), /another commit/);
});
