import fs from "node:fs";
import path from "node:path";
import { shellQuote } from "./sh-quote.mts";

export const AUTH_STATUS_FAKE = path.join(
	__dirname,
	"fixtures",
	"auth-status.js",
);

export function buildAuthStatusHandlerBranch(): string {
	return `if (argv[0] === "auth" || (argv[0] === "daemon" && argv[1] === "status")) {
	const r = require(${JSON.stringify(path.join(__dirname, "run-in-process.js"))}).runInProcess(${JSON.stringify(AUTH_STATUS_FAKE)}, argv, { cwd, env });
	out(r.stdout);
	err(r.stderr);
	exit(r.status);
}`;
}

export function buildAuthStatusBranch(): string {
	return `if [ "$1" = "auth" ] || [ "$1 $2" = "daemon status" ]; then exec ${shellQuote(process.execPath)} ${shellQuote(AUTH_STATUS_FAKE)} "$@"; fi`;
}

export function buildAuthStatusNodeBranch(): string {
	return `if (process.argv[2] === "auth" || (process.argv[2] === "daemon" && process.argv[3] === "status")) require(${JSON.stringify(AUTH_STATUS_FAKE)});`;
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
