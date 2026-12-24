import { z } from "zod";
import { selectProvider } from "./provider-registry.mjs";

const providers = ["claude", "codex"];
const finding = z.object({
  file: z.string().trim().min(1).max(512), line: z.int().positive(),
  severity: z.enum(["P0", "P1", "P2", "P3"]), title: z.string().trim().min(1).max(300),
  evidence: z.string().trim().min(1).max(1500)
});
const report = z.object({ findings: z.array(finding).max(50) });
const format = [
  "Review independently. Return only JSON with a findings array, at most 50 issues, highest severity first.",
  'Each issue: {"file":"relative/path","line":1,"severity":"P0","title":"specific defect","evidence":"how to reproduce"}.',
  "Use P0 (critical) through P3 (minor). Use an empty array if there are no supported findings."
].join("\n");

export function consolidate(replies) {
  const groups = new Map();
  for (const name of providers) {
    const json = replies[name].trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    let findings;
    try { ({ findings } = report.parse(JSON.parse(json))); }
    catch { throw new Error("Invalid review from " + name + ". Read the raw report with poll and part."); }
    for (const issue of findings) {
      const location = issue.file.replace(/^\.\//, "") + ":" + issue.line;
      const key = JSON.stringify([location, issue.title.toLowerCase().replace(/\s+/g, " ")]);
      if (!groups.has(key)) groups.set(key, { location, title: issue.title, reports: [] });
      const reports = groups.get(key).reports;
      if (!reports.some(r => r.provider === name && r.severity === issue.severity)) {
        reports.push({ provider: name, severity: issue.severity });
      }
    }
  }
  const severity = group => group.reports.map(r => r.severity).sort()[0];
  return [...groups.values()].sort((a, b) => severity(a).localeCompare(severity(b)))
    .map(({ location, title, reports }) => {
      const labels = reports.map(r => r.provider + " " + r.severity).join(", ");
      const conflict = new Set(reports.map(r => r.severity)).size > 1;
      return (conflict ? "Severity mismatch " : "") + "[" + labels + "] " + location + " " + title;
    }).join("\n") || "Both reports returned zero findings.";
}

// One read-only admission and one before/after check span both native turns.
// Never send a provider the other provider's reply or treat silence as a vote.
export async function compare(ctx, options, job) {
  const children = [];
  job.parts = {};
  job.reviews = {};
  ctx.interrupt = () => { for (const child of children) child.interrupt?.(); };
  const tasks = providers.map(async name => {
    const adapter = selectProvider({ provider: name });
    const settings = options[name] ?? {};
    const record = job.reviews[name] = { ...settings, transport: adapter.transport };
    const child = {
      signal: ctx.signal,
      checkpoint: ctx.checkpoint,
      cancel: ctx.cancel,
      child(pid, stop) { this.interrupt = stop;
        try { ctx.recordChild(name, pid); } catch (error) { stop(); throw error; } },
      session(id) { record.sessionId = id; },
      event(type, value) {
        // The two reports are opt-in via poll(part), including in verbose mode.
        if (type !== "message") ctx.event(name + "." + type, value);
      },
      usage(value) { if (value) record.usage = value; }
    };
    children.push(child);
    const answer = await adapter.run(child, { ...settings, cwd: options.cwd, access: "read-only",
      goal: options.goal + "\n\n" + format });
    if (typeof answer !== "string" || answer.length > 1_000_000) throw new Error("Invalid report size");
    job.parts[name] = answer;
  });
  const settled = await Promise.allSettled(tasks);
  const failures = settled.flatMap((item, i) =>
    item.status === "rejected" ? [providers[i] + ": " + item.reason.message] : []);
  if (failures.length) throw new Error(failures.join("\n"));
  return consolidate(job.parts);
}
