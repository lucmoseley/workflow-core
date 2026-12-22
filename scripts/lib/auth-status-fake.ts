import fs from "node:fs";
import path from "node:path";
import { shellQuote } from "./sh-quote.mts";

export const AUTH_STATUS_FAKE = path.join(
	__dirname,
	"fixtures",
	"auth-status.sh",
);

export const AUTH_STATUS_SHELL = "/bin/sh";

const SIGNAL_STATUS_MODULE = path.join(__dirname, "signal-status.js");
const STATUS_EXPRESSION = `require(${JSON.stringify(SIGNAL_STATUS_MODULE)}).childStatus(r.status, r.signal, 1)`;

export function buildAuthStatusHandlerBranch(): string {
	return `if (argv[0] === "auth" || (argv[0] === "daemon" && argv[1] === "status")) {
	const r = require("node:child_process").spawnSync(${JSON.stringify(AUTH_STATUS_SHELL)}, [${JSON.stringify(AUTH_STATUS_FAKE)}, ...argv], { cwd, env, encoding: "utf8" });
	out(r.stdout);
	err(r.stderr);
	exit(${STATUS_EXPRESSION});
}`;
}

export interface SlowStatus {
	callLog: string;
	delayS: number;
}

export function buildAuthStatusBranch(slow?: SlowStatus): string {
	const answer = `${AUTH_STATUS_SHELL} ${shellQuote(AUTH_STATUS_FAKE)} "$@"`;
	const log = slow && shellQuote(slow.callLog);
	const run = slow
		? `echo "$*" >> ${log}; sleep ${slow.delayS}; echo "auth answered" >> ${log}; exec ${answer}`
		: `exec ${answer}`;
	return `if [ "$1" = "auth" ] || [ "$1 $2" = "daemon status" ]; then ${run}; fi`;
}

export function buildAuthStatusNodeBranch(): string {
	return `if (process.argv[2] === "auth" || (process.argv[2] === "daemon" && process.argv[3] === "status")) { const r = require("node:child_process").spawnSync(${JSON.stringify(AUTH_STATUS_SHELL)}, [${JSON.stringify(AUTH_STATUS_FAKE)}, ...process.argv.slice(2)], { stdio: "inherit" }); process.exit(${STATUS_EXPRESSION}); }`;
}

export const REFUSED_AUTH: [string, Record<string, string>][] = [
	["ANTHROPIC_API_KEY", { ANTHROPIC_API_KEY: "k" }],
	["ANTHROPIC_AUTH_TOKEN", { ANTHROPIC_AUTH_TOKEN: "t" }],
	["ANTHROPIC_BASE_URL", { ANTHROPIC_BASE_URL: "http://127.0.0.1:9" }],
	["CLAUDE_CODE_USE_BEDROCK", { CLAUDE_CODE_USE_BEDROCK: "1" }],
];
export const ADMITTED_AUTH: [string, Record<string, string>][] = [
	["a plain seat", {}],
	["CLAUDE_CODE_OAUTH_TOKEN", { CLAUDE_CODE_OAUTH_TOKEN: "t" }],
];

export function writeSeatHelper(configDir: string): void {
	fs.mkdirSync(configDir, { recursive: true });
	fs.writeFileSync(
		path.join(configDir, "settings.json"),
		JSON.stringify({ apiKeyHelper: "echo k" }),
	);
}
