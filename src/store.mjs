import { DatabaseSync } from "node:sqlite";
import { mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function dataDirectory() {
  return process.env.MUEJEJE_HOME || process.env.PLUGIN_DATA ||
    join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "agents-muejeje");
}

function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== "ESRCH"; }
}

// An exclusive partial index admits at most one writer or coherent review
// per common Git directory. Committing the result also releases custody.
export class JobStore {
  #db;
  constructor(directory = dataDirectory()) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.home = realpathSync(directory);
    this.#db = new DatabaseSync(join(this.home, "jobs.sqlite"));
    this.#db.exec(`
      PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY, session TEXT, owner INTEGER, repository TEXT,
        active INTEGER NOT NULL, cancel INTEGER DEFAULT 0, data TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS custody ON jobs(repository) WHERE active=1;
      CREATE UNIQUE INDEX IF NOT EXISTS turns ON jobs(session) WHERE active=1;
      CREATE INDEX IF NOT EXISTS admissions ON jobs(repository);
      CREATE INDEX IF NOT EXISTS history ON jobs(session);
    `);
    this.reconcile();
  }

  reconcile() {
    for (const row of this.#db.prepare("SELECT owner,data FROM jobs WHERE active=1").all()) {
      if (alive(row.owner)) continue;
      const job = JSON.parse(row.data);
      if (job.status === "orphaned") continue;
      job.status = "orphaned";
      job.error = "MCP owner disappeared. Check the native process before recovering this job.";
      this.#db.prepare("UPDATE jobs SET data=? WHERE id=? AND active=1 AND owner=?")
        .run(JSON.stringify(job), job.jobId, row.owner);
    }
  }

  recover(id) {
    this.reconcile();
    const job = this.get(id);
    if (job.status !== "orphaned" || [job.pid, ...Object.values(job.children ?? {})].some(pid => pid && alive(pid))) {
      throw new Error("Recovery requires an orphaned job with no live recorded child");
    }
    job.status = "interrupted";
    job.error = "Recovered by the local operator";
    this.#db.prepare("UPDATE jobs SET data=?,active=0 WHERE id=? AND active=1").run(JSON.stringify(job), id);
  }

  save(job) {
    const session = job.sessionId ? job.provider + "/" + job.sessionId : null;
    const active = ["running", "interrupting", "orphaned"].includes(job.status);
    try {
      // SQLite orders cancellation and publication. A separate preflight
      // read of the cancel flag cannot guard the final write across hosts.
      const { changes } = this.#db.prepare(`
        INSERT INTO jobs (id,session,owner,repository,active,data) VALUES (?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET session=excluded.session,active=excluded.active,data=excluded.data
        WHERE jobs.active=1 AND jobs.owner=excluded.owner
          AND jobs.repository IS excluded.repository
          AND (jobs.session IS NULL OR jobs.session=excluded.session)
          AND (jobs.cancel=0 OR ? <> 'completed')
      `).run(job.jobId, session, process.pid, job.repository ?? null, Number(active), JSON.stringify(job), job.status);
      if (changes !== 1) {
        if (job.status === "completed" && this.cancelled(job.jobId)) {
          throw new DOMException("Cancelled before publication", "AbortError");
        }
        throw new Error("Job ownership changed or the job is already final");
      }
    } catch (error) {
      if (error.message.includes("UNIQUE constraint failed: jobs.session")) throw new Error("Session already has an active turn");
      if (error.message.includes("UNIQUE constraint failed: jobs.repository")) throw new Error("Repository custody is busy");
      throw error;
    }
  }

  get(id) {
    const row = this.#db.prepare("SELECT data FROM jobs WHERE id=?").get(id);
    if (!row) throw new Error("Unknown jobId");
    return JSON.parse(row.data);
  }

  previous(provider, sessionId) {
    const row = this.#db.prepare("SELECT data FROM jobs WHERE session=? ORDER BY rowid DESC LIMIT 1")
      .get(provider + "/" + sessionId);
    return row && JSON.parse(row.data);
  }

  recent(cwd, limit = 5) {
    this.reconcile();
    return this.#db.prepare(`SELECT id, json_extract(data,'$.provider') AS provider,
      json_extract(data,'$.status') AS status, json_extract(data,'$.sessionId') AS sessionId
      FROM jobs WHERE json_extract(data,'$.cwd')=? ORDER BY rowid DESC LIMIT ?`).all(cwd, limit)
      .map(({ id, ...row }) => ({ jobId: id, ...row }));
  }

  // Rows are retained after completion, so even a short-lived admission
  // that starts and finishes during a Git read changes this identifier.
  lastAdmission(key) {
    return this.#db.prepare("SELECT id FROM jobs WHERE repository=? ORDER BY rowid DESC LIMIT 1").get(key)?.id;
  }

  ownership(key) {
    const row = this.#db.prepare("SELECT id, data FROM jobs WHERE repository=? AND active=1").get(key);
    if (!row) return null;
    const { review, status } = JSON.parse(row.data);
    return { executionId: row.id, custodyKind: review ? "coherent-review" : "write",
      state: status === "running" ? "ACTIVE" : "ORPHANED" };
  }

  cancel(id) { this.#db.prepare("UPDATE jobs SET cancel=1 WHERE id=? AND active=1").run(id); }
  cancelled(id) { return !!this.#db.prepare("SELECT cancel FROM jobs WHERE id=?").get(id)?.cancel; }
  close() { this.#db.close(); }
}
