import { caught } from "./caught.js";
import { scriptPath } from "./script-path.js";
import { readCommandFor } from "./workflow-core-config.js";

// guess, workflow-core#6140
export const HEAP_CAP = "NODE_OPTIONS=--max-old-space-size=2048";

export const vitestRunner = (env: NodeJS.ProcessEnv = process.env) =>
	`${HEAP_CAP} node ${scriptPath("run-vitest.js", env)}`;

export function nameTestCommand(opts: Parameters<typeof readCommandFor>[1]) {
	let declared: ReturnType<typeof readCommandFor>;
	try {
		declared = readCommandFor("test", opts);
	} catch (err) {
		return `the declared test command (unknown: ${caught(err).message.replace(/\.$/, "")})`;
	}
	return `\`${declared ?? vitestRunner(opts?.env)}\``;
}
