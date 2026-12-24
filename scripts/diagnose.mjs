import { diagnose } from "../src/diagnostics.mjs";
import { names } from "../src/provider-registry.mjs";

const requested = process.argv.slice(2);
const providers = requested.length ? requested : names;
if (!providers.every(name => names.includes(name))) throw new Error("Use npm run diagnose -- [claude] [codex]");
const signal = AbortSignal.timeout(10000);
const reports = await Promise.all(providers.map(name => diagnose(name, process.cwd(), signal)));
for (const { provider, version, status } of reports) {
  console.log(provider, version ?? "unknown", status);
  if (status !== "signed-in") process.exitCode = 1;
}
