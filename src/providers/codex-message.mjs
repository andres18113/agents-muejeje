// App Server uses camel case and the SDK uses snake case. Older models can
// omit the phase. Explicit progress is never a final answer.
export function finalMessage(item) {
  return (item.type === "agentMessage" || item.type === "agent_message") &&
    (item.phase == null || item.phase === "final_answer");
}
