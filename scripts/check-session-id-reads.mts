#!/usr/bin/env node
import type * as Ts from "typescript";
import type { CheckSpec } from "./lib/check.js";
import { runCheck } from "./lib/check.js";
import { heresySpec, parseLineSites } from "./lib/heresy-scan.js";
import { hostPackage } from "./lib/host-package.js";

const VAR = "CLAUDE_CODE_SESSION_ID";
const DELETE = /\bdelete\s[^;,)]*/g;
const NOT_WRITE = String.raw`(?!\s*=(?![=>]))`;
const READ_SHAPES = [
	new RegExp(`\\.${VAR}\\b${NOT_WRITE}`),
	new RegExp(`\\[\\s*(["'\`])${VAR}\\1\\s*\\]${NOT_WRITE}`),
];

const keyText = (ts: typeof Ts, key: Ts.Node | undefined): string | null => {
	if (!key) return null;
	if (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) return key.text;
	if (ts.isComputedPropertyName(key) && ts.isStringLiteralLike(key.expression))
		return key.expression.text;
	return null;
};

const isDropped = (ts: typeof Ts, target: Ts.Node) =>
	ts.isIdentifier(target) && target.text === "_";

function isAssignmentTarget(ts: typeof Ts, node: Ts.Node): boolean {
	const up = node.parent;
	if (ts.isBinaryExpression(up))
		return (
			up.left === node && up.operatorToken.kind === ts.SyntaxKind.EqualsToken
		);
	if (ts.isForOfStatement(up) || ts.isForInStatement(up))
		return up.initializer === node;
	if (ts.isPropertyAssignment(up))
		return up.initializer === node && isAssignmentTarget(ts, up.parent);
	if (ts.isArrayLiteralExpression(up) || ts.isSpreadElement(up))
		return isAssignmentTarget(ts, up);
	return false;
}

const isVarBinding = (ts: typeof Ts, node: Ts.Node) =>
	ts.isBindingElement(node) &&
	ts.isObjectBindingPattern(node.parent) &&
	keyText(ts, node.propertyName ?? node.name) === VAR &&
	!isDropped(ts, node.name);

const isVarAssignment = (ts: typeof Ts, node: Ts.Node) =>
	(ts.isShorthandPropertyAssignment(node) && node.name.text === VAR) ||
	(ts.isPropertyAssignment(node) &&
		keyText(ts, node.name) === VAR &&
		!isDropped(ts, node.initializer));

const isVarAssignmentTarget = (ts: typeof Ts, node: Ts.Node) =>
	isVarAssignment(ts, node) &&
	ts.isObjectLiteralExpression(node.parent) &&
	isAssignmentTarget(ts, node.parent);

function parseDestructureLines(ts: typeof Ts, rel: string, source: string) {
	const file = ts.createSourceFile(rel, source, ts.ScriptTarget.Latest, true);
	const lines = new Set<number>();
	const mark = (node: Ts.Node) =>
		lines.add(file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1);
	const visit = (node: Ts.Node) => {
		if (isVarBinding(ts, node) || isVarAssignmentTarget(ts, node)) mark(node);
		ts.forEachChild(node, visit);
	};
	visit(file);
	return lines;
}

const SESSION_ID_LIB = "scripts/lib/session-id.js";

const FIX = `call fromEnv() from ${SESSION_ID_LIB}, as scripts/session-arbiter.js does, or reportOwner() where the program reports for a session; pass a port's env as scripts/lib/post-commit-steps.js's fromEnv(io.env) does. Its null is the one "no session" (#7393).`;

type Loaded = ReturnType<typeof hostPackage>;

export function sessionIdReadsSpec(loadTypescript: () => Loaded): CheckSpec {
	let loaded: Loaded | null = null;
	const typescript = () => {
		loaded ??= loadTypescript();
		return loaded;
	};
	const destructureLines = (rel: string, source: string) => {
		if (!source.includes(VAR)) return new Set<number>();
		const ts = typescript();
		return ts.ok
			? parseDestructureLines(ts.module, rel, source)
			: new Set<number>();
	};
	return heresySpec({
		name: "session-id-reads",
		dirs: ["scripts", ".claude/skills"],
		skip: [SESSION_ID_LIB],
		breaches: [
			{
				tag: "SESSION-ID-READ",
				sites: (program, rel) => {
					const destructured = destructureLines(rel, program.source);
					return parseLineSites(program, (line, i) => {
						const kept = line.replace(DELETE, "");
						return (
							destructured.has(i + 1) || READ_SHAPES.some((re) => re.test(kept))
						);
					});
				},
				message: (rel, site) =>
					`${rel}:${site.line} reads CLAUDE_CODE_SESSION_ID itself (\`${site.text}\`). Fix: ${FIX}`,
			},
		],
		summary: { phrase: `read ${VAR} outside fromEnv()`, fix: FIX },
		finish(ctx, scanned) {
			if (loaded && !loaded.ok) {
				const missing = `did not judge destructured reads: ${loaded.message}`;
				ctx.say(`WARN ${missing}`);
				ctx.warn("NOT-RUN", missing);
			}
			return {
				okLine: `${scanned} program(s), no ${VAR} read outside fromEnv().`,
				noun: `${VAR} read(s) outside fromEnv()`,
			};
		},
	});
}

export const SPEC = sessionIdReadsSpec(() =>
	hostPackage("typescript", import.meta.dirname),
);

if (import.meta.main) runCheck(SPEC);
