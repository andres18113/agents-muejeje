// Preload only in the test MCP process. Exercise real pipes and process exit
// codes on Windows and POSIX without needing platform-specific shell wrappers.
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { fileURLToPath } from "node:url";

const spawn = childProcess.spawn;
const fixture = fileURLToPath(new URL("native-provider.mjs", import.meta.url));
childProcess.spawn = (command, args, options) => {
  if (!["codex", "claude"].includes(command)) return spawn(command, args, options);
  options.env.HOME = process.env.MUEJEJE_HOME;
  return spawn(process.execPath, [fixture, command, ...args], options);
};
const execFile = childProcess.execFile;
childProcess.execFile = (command, args, options, callback) => {
  if (command !== "codex") return execFile(command, args, options, callback);
  return execFile(process.execPath, [fixture, command, ...args], options, callback);
};
syncBuiltinESMExports();
