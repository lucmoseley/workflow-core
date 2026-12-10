#!/usr/bin/env node
const { runCheck } = require("./lib/check");
const { parseLineSites, heresySpec } = require("./lib/heresy-scan.js");

const VAR = "CLAUDE_CODE_SESSION_ID";
const DELETE = /\bdelete\s[^;,)]*/g;
const NOT_WRITE = String.raw`(?!\s*=(?![=>]))`;
const READ_SHAPES = [
	new RegExp(`\\.${VAR}\\b${NOT_WRITE}`),
	new RegExp(`\\[\\s*(["'\`])${VAR}\\1\\s*\\]${NOT_WRITE}`),
	new RegExp(`\\{[^{}]*\\b${VAR}\\b(?!\\s*:\\s*_\\b)[^}]*\\}\\s*=(?![=>])`),
];
const SESSION_ID = "scripts/lib/session-id.js";

const FIX = `call fromEnv() from ${SESSION_ID}, as scripts/session-arbiter.js does, or reportOwner() where the program reports for a session; pass a port's env as scripts/lib/post-write.js's fromEnv(ctx.env) does. Its null is the one "no session" (#7393).`;

/** @type {import("./lib/check").CheckSpec} */
const SPEC = heresySpec({
	name: "session-id-reads",
	dirs: ["scripts", ".claude/skills"],
	skip: [SESSION_ID],
	breaches: [
		{
			tag: "SESSION-ID-READ",
			sites: (program) =>
				parseLineSites(program, (line) => {
					const kept = line.replace(DELETE, "");
					return READ_SHAPES.some((re) => re.test(kept));
				}),
			message: (rel, site) =>
				`${rel}:${site.line} reads CLAUDE_CODE_SESSION_ID itself (\`${site.text}\`). Fix: ${FIX}`,
		},
	],
	summary: { phrase: `read ${VAR} outside fromEnv()`, fix: FIX },
	finish(_ctx, scanned) {
		return {
			okLine: `${scanned} program(s), no ${VAR} read outside fromEnv().`,
			noun: `${VAR} read(s) outside fromEnv()`,
		};
	},
});

module.exports = { SPEC };
if (require.main === module) runCheck(SPEC);
