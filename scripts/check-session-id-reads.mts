#!/usr/bin/env node
import type { CheckSpec } from "./lib/check.js";
import { runCheck } from "./lib/check.js";
import {
	heresySpec,
	parseLineSites,
	parseMatchSites,
} from "./lib/heresy-scan.js";

const VAR = "CLAUDE_CODE_SESSION_ID";
const DELETE = /\bdelete\s[^;,)]*/g;
const NOT_WRITE = String.raw`(?!\s*=(?![=>]))`;
const READ_SHAPES = [
	new RegExp(`\\.${VAR}\\b${NOT_WRITE}`),
	new RegExp(`\\[\\s*(["'\`])${VAR}\\1\\s*\\]${NOT_WRITE}`),
];
const PATTERN_BODY = String.raw`(?:[^{}]|\{[^{}]*\})*`;
const DESTRUCTURE = new RegExp(
	`\\{${PATTERN_BODY}\\b${VAR}\\b(?!\\s*:\\s*_\\b)${PATTERN_BODY}\\}\\s*=(?![=>])`,
	"g",
);
const SESSION_ID_LIB = "scripts/lib/session-id.js";

const FIX = `call fromEnv() from ${SESSION_ID_LIB}, as scripts/session-arbiter.js does, or reportOwner() where the program reports for a session; pass a port's env as scripts/lib/post-commit-steps.js's fromEnv(io.env) does. Its null is the one "no session" (#7393).`;

export const SPEC: CheckSpec = heresySpec({
	name: "session-id-reads",
	dirs: ["scripts", ".claude/skills"],
	skip: [SESSION_ID_LIB],
	breaches: [
		{
			tag: "SESSION-ID-READ",
			sites: (program) => {
				const sites = parseLineSites(program, (line) => {
					const kept = line.replace(DELETE, "");
					return READ_SHAPES.some((re) => re.test(kept));
				});
				const seen = new Set(sites.map((s) => s.line));
				return [
					...sites,
					...parseMatchSites(program, DESTRUCTURE).filter(
						(s) => !seen.has(s.line),
					),
				].sort((a, b) => a.line - b.line);
			},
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

if (import.meta.main) runCheck(SPEC);
