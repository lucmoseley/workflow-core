import { spawnSync } from "node:child_process";
import path from "node:path";
import { probe } from "./call-cost-esm-lib.mts";

await Promise.resolve(probe);
spawnSync(process.execPath, [
	path.join(import.meta.dirname, "call-cost-child.js"),
]);
if (process.argv[2] === "fail") process.exitCode = 4;
