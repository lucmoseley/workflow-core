import { spawnSync } from "node:child_process";

export const deadPid = (): number => spawnSync("true").pid ?? 0;
