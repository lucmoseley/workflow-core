import path from "node:path";
import { runInProcess } from "./run-in-process.js";

export const SCRIPT = path.join(__dirname, "..", "report-new-shared-faults.js");
export const CHECKERS_ENV = "WFC_SHARED_FAULT_CHECKERS";

export const lines = (s: string) => (s ? s.replace(/\n$/, "").split("\n") : []);

export function run(
	ref: string,
	{
		checkers,
		cwd,
		env,
	}: {
		checkers: Record<string, string>;
		cwd: string;
		env?: NodeJS.ProcessEnv;
	},
) {
	const r = runInProcess(SCRIPT, [ref], {
		cwd,
		env: {
			...process.env,
			...env,
			CLAUDE_PROJECT_DIR: cwd,
			[CHECKERS_ENV]: JSON.stringify(checkers),
		},
	});
	return { code: r.status, out: lines(r.stdout), err: lines(r.stderr) };
}
