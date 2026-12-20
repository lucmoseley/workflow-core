#!/usr/bin/env node
import { parseOrCode } from "./lib/cli-args.js";
import { recordReviewerRoute } from "./lib/dispatch-gate.js";
import { buildHostPorts } from "./lib/dispatch-gate-host.js";
import { hostAdapters } from "./lib/guard-host-ports.js";
import { hostRoot } from "./lib/host-root.js";
import { scriptPath } from "./lib/script-path.js";
import { fromEnv } from "./lib/session-id.js";
import { writeFd } from "./lib/write-fd.js";

const USAGE = `usage: node ${scriptPath("review-route.mts")}`;

function main(): number {
	let code = 0;
	const log = (what: string) => {
		code = 1;
		writeFd(2, `review-route: ${what}\n`);
	};
	const parsed = parseOrCode(process.argv.slice(2), {
		usage: USAGE,
		flags: {},
		max: 0,
	});
	if (typeof parsed === "number") return parsed;
	const session = fromEnv();
	if (!session) {
		log("CLAUDE_CODE_SESSION_ID is not set, so no route was recorded");
		return code;
	}
	const root = hostRoot();
	const fields = recordReviewerRoute({
		...hostAdapters(root, log),
		...buildHostPorts({ root, log }),
		log,
		session,
	});
	if (fields.length > 0) writeFd(1, `${fields.join("\n")}\n`);
	else if (code !== 0) log("no route was recorded");
	return code;
}

process.exitCode = main();
