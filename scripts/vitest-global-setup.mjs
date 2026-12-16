// vitest globalSetup (#484): the run's temporary folder is set before any worker starts, removed after the last.
import { startRunTmp } from "./test-tmp.mjs";

export default function setup() {
  const run = startRunTmp();
  return () => run.finish();
}
