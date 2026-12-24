import { usage } from "../usage.mjs";
import { Codex } from "@openai/codex-sdk";
import { environment } from "../process.mjs";

export async function runSdk(context, { cwd, goal, access, model, effort, sessionId }) {
  const codex = new Codex({
    codexPathOverride: "codex", env: environment("codex"),
    configOverrides: ['plugins."agents-muejeje@muejeje".enabled=false']
  });
  const options = {
    workingDirectory: cwd, sandboxMode: access, approvalPolicy: "never",
    model, modelReasoningEffort: effort, skipGitRepoCheck: true
  };
  const thread = sessionId ? codex.resumeThread(sessionId, options) : codex.startThread(options);
  const { events } = await thread.runStreamed(goal, { signal: context.signal });
  let reply;
  let completed = false;
  for await (const event of events) {
    switch (event.type) {
      case "thread.started":
        context.session(event.thread_id);
        break;
      case "item.started":
        context.event("item", event.item.type);
        break;
      case "item.completed":
        if (event.item.type === "agent_message") reply = event.item.text;
        break;
      case "turn.completed":
        context.usage(usage(event.usage));
        completed = true;
        break;
      case "turn.failed":
        throw new Error(event.error.message);
      case "error":
        throw new Error(event.message);
    }
  }
  if (!completed || typeof reply !== "string") throw new Error("Codex SDK ended without a final message");
  return reply;
}
