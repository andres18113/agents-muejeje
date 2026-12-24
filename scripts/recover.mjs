import { JobStore } from "../src/store.mjs";
const [id, confirmation] = process.argv.slice(2);
if (!id || confirmation !== "--confirmed-stopped") throw new Error("Usage: npm run recover -- JOB_ID --confirmed-stopped");
const store = new JobStore();
try { store.recover(id); } finally { store.close(); }
