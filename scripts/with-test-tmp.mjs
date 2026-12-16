// `node scripts/with-test-tmp.mjs <command> [args]`: runs the command with its own temporary folder (#484).
import { runWithTmp } from "./test-tmp.mjs";

const [command, ...args] = process.argv.slice(2);
process.exit(runWithTmp(command, args, { shell: process.platform === "win32" }));
