import { inspectClaude, runClaude } from "./providers/claude.mjs";
import { inspectCodex, runCodex } from "./providers/codex.mjs";
import { runSdk } from "./providers/sdk.mjs";

const providers = [
  { name: "claude", transport: "cli", run: runClaude, inspect: inspectClaude,
    features: ["resume", "events", "interrupt"] },
  { name: "codex", transport: "app-server", run: runCodex, inspect: inspectCodex,
    features: ["resume", "events", "interrupt", "steer", "model-list", "skill-list"] },
  { name: "codex", transport: "sdk", run: runSdk, inspect: inspectCodex,
    features: ["resume", "events", "interrupt"] }
];

export const names = [...new Set(providers.map(p => p.name))];
export const transports = providers.map(p => p.transport);
export const features = [...new Set(providers.flatMap(p => p.features))];
export const catalog = providers.map(({ name, transport, features }) => ({ provider: name, transport, features }));

export function selectProvider({ provider, transport, requires = [], requireSteer, sessionId }) {
  if (sessionId && !provider) throw new Error("Specify the original provider to resume");
  const needs = requireSteer ? [...requires, "steer"] : requires;
  const candidates = !provider && process.env.MUEJEJE_HOST === "claude"
    ? providers.filter(p => p.name === "codex") : providers;
  const adapter = candidates.find(p => (!provider || provider === p.name) &&
    (!transport || transport === p.transport) && needs.every(f => p.features.includes(f)));
  if (!adapter) throw new Error("No matching provider and transport for the requested capabilities");
  return adapter;
}
