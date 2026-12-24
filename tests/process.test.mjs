import assert from "node:assert/strict";
import { delimiter } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { environment } from "../src/process.mjs";

test("the SDK's npm shim cannot shadow the user's installed CLI", () => {
  const previous = process.env.PATH;
  const localBin = fileURLToPath(new URL("../node_modules/.bin", import.meta.url));
  try {
    process.env.PATH = [localBin, "native-bin", "other-bin"].join(delimiter);
    assert.equal(environment("codex").PATH, ["native-bin", "other-bin"].join(delimiter));
  } finally { process.env.PATH = previous; }
});
