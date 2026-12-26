import fs from "node:fs";
import path from "node:path";
import { caught, orFallback } from "./caught.js";
import { now } from "./clock.js";
import { machineMarkerPath } from "./machine-marker.js";
import { fromEnv } from "./session-id.js";
import { resolveKey } from "./workflow-core-config.js";

export const RULING_CHECK_LOG = "ruling-checks.jsonl";

export type RulingCheck = "anchor" | "trailer";
export type RulingOutcome =
	| "refused"
	| "shown"
	| "superseded"
	| "departed"
	| "stands"
	| "override"
	| "split";

export interface NonPass {
	ids: string[];
	outcome: RulingOutcome;
}

export function logNonPasses(
	root: string,
	check: RulingCheck,
	rows: readonly NonPass[],
): string | null {
	if (rows.length === 0) return null;
	try {
		const file = machineMarkerPath(RULING_CHECK_LOG, process.env);
		const tracker = orFallback(
			() => resolveKey("tracker", { root }),
			undefined,
		);
		const repo =
			typeof tracker === "string" && tracker ? tracker : path.basename(root);
		const at = new Date(now()).toISOString();
		const session = fromEnv();
		const lines = rows.map((r) =>
			JSON.stringify({
				at,
				session,
				repo,
				check,
				ids: r.ids,
				outcome: r.outcome,
			}),
		);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.appendFileSync(file, `${lines.join("\n")}\n`);
		return null;
	} catch (e) {
		return `the ${check} check's log line was not written: ${caught(e).message}`;
	}
}
