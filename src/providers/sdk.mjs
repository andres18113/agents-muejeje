import { finalMessage } from "./codex-message.mjs";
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
  context.checkpoint();
  const { events } = await thread.runStreamed(goal, { signal: context.signal });
  let reply;
  let completed = false;
  let threadId = sessionId;
  try {
    context.checkpoint();
    for await (const event of events) {
      switch (event.type) {
        case "thread.started":
          context.session(event.thread_id);
          threadId = event.thread_id;
          break;
        case "item.started":
          context.event("item", event.item.type);
          break;
        case "item.completed":
          if (finalMessage(event.item)) reply = event.item.text;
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
  } catch (cause) {
    // An early iterator return can ask the SDK child to stop without waiting
    // for exit. The SDK does not hand us a process handle to verify it.
    if (access !== "workspace-write") throw cause;
    throw Object.assign(new Error("SDK stream failed before writer termination was proven", { cause }),
      { sideEffectsUnproven: true, terminationProven: false });
  }
  if (typeof threadId !== "string" || !threadId.trim()) throw new Error("Codex SDK ended without a thread ID");
  if (!completed || typeof reply !== "string") throw new Error("Codex SDK ended without a final message");
  return reply;
}
