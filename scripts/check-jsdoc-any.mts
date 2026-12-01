#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import type * as Ts from "typescript";
import type {
	CheckResult,
	CheckSpec,
	Ctx,
	FaultItem,
	Sides,
} from "./lib/check.js";
import { baselineOf, runCheck } from "./lib/check.js";
import { spawnGitSync } from "./lib/git.js";
import { hostPackage, resolveHostPackage } from "./lib/host-package.js";
import { worktreeRoot } from "./lib/host-root.js";
import { isTestKind } from "./lib/test-kind.mts";

type Typescript = typeof Ts;

interface Site {
	readonly line: number;
	readonly annotation: string;
	readonly owner: string;
}

const SCRIPTS = "scripts";
const SKILLS = path.join(".claude", "skills");
const REMEDY =
	"Write `unknown` and narrow it before use (§G3, §N8), or convert the file to .mts.";

const LIST = "--list";

const IN_SCOPE =
	/^(?:scripts\/.+|\.claude\/skills\/[^/]+\/scripts\/[^/]+)\.js$/;

const inScope = (rel: string): boolean =>
	IN_SCOPE.test(rel) && !isTestKind(rel);

function asTypescript(mod: unknown): Typescript | null {
	if (typeof mod !== "object" || mod === null) return null;
	return typeof Reflect.get(mod, "createSourceFile") === "function"
		? (mod as Typescript)
		: null;
}

function loadTypescript(): { ts: Typescript } | { message: string } {
	const loaded = hostPackage("typescript", import.meta.dirname);
	if (!loaded.ok) return { message: loaded.message };
	const ts = asTypescript(loaded.module as unknown);
	return ts
		? { ts }
		: { message: "the host's typescript exposes no createSourceFile" };
}

const JSDOC_BODY = /\/\*\*(?=([\s\S]*?)\*\/)/g;
const LINE_STAR = /^[ \t]*\*/gm;
const ANY_STAR_OR_ESCAPE = /\bany\b|\*|\\u/;
const BRACE_ENDS_LINE = /\{[\s\u0085\u200b]*$/m;

const mayCarryJsdocAny = (text: string): boolean =>
	[...text.matchAll(JSDOC_BODY)].some((m) => {
		const body = m[1] ?? "";
		return (
			BRACE_ENDS_LINE.test(body) ||
			ANY_STAR_OR_ESCAPE.test(body.replace(LINE_STAR, ""))
		);
	});

const isTag = (node: Ts.Node): node is Ts.JSDocTag => "tagName" in node;

function annotationOf(
	ts: Typescript,
	node: Ts.Node,
	sf: Ts.SourceFile,
): string {
	let type: Ts.Node = node;
	for (let at: Ts.Node | undefined = node; at; at = at.parent) {
		if (ts.isJSDocTypeExpression(at)) type = at;
		if (isTag(at)) return `@${at.tagName.text} ${type.getText(sf)}`;
		if (ts.isJSDoc(at)) break;
	}
	return type.getText(sf);
}

function nameOf(ts: Typescript, node: Ts.Node, sf: Ts.SourceFile): string {
	if (ts.isVariableStatement(node)) {
		const [first] = node.declarationList.declarations;
		return first === undefined ? "" : first.name.getText(sf);
	}
	if (ts.isExpressionStatement(node) && ts.isBinaryExpression(node.expression))
		return node.expression.left.getText(sf);
	const name = (node as { name?: Ts.Node }).name;
	return name && ts.isIdentifier(name) ? name.text : "";
}

function ownerOf(ts: Typescript, host: Ts.Node, sf: Ts.SourceFile): string {
	for (let at: Ts.Node | undefined = host; at; at = at.parent) {
		const name = nameOf(ts, at, sf);
		if (name) return name;
	}
	return "";
}

function jsdocAnySites(ts: Typescript, text: string): Site[] {
	const sf = ts.createSourceFile(
		"x.js",
		text,
		ts.ScriptTarget.Latest,
		true,
		ts.ScriptKind.JS,
	);
	const sites: Site[] = [];
	const visit = (node: Ts.Node, owner: string | null): void => {
		if (
			owner !== null &&
			(node.kind === ts.SyntaxKind.AnyKeyword ||
				node.kind === ts.SyntaxKind.JSDocAllType)
		)
			sites.push({
				line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
				annotation: annotationOf(ts, node, sf),
				owner,
			});
		const docs = (node as { jsDoc?: readonly Ts.JSDoc[] }).jsDoc ?? [];
		for (const doc of docs) visit(doc, ownerOf(ts, node, sf));
		ts.forEachChild(node, (child) => visit(child, owner));
	};
	visit(sf, null);
	return sites;
}

function heldSites(
	root: string,
	files: readonly string[],
): { held: { rel: string; sites: Site[] }[] } | { message: string } {
	const candidates = files
		.map((rel) => ({
			rel,
			text: fs.readFileSync(path.join(root, rel), "utf8"),
		}))
		.filter((t) => mayCarryJsdocAny(t.text));
	if (candidates.length === 0) return { held: [] };
	const loaded = loadTypescript();
	if ("message" in loaded) return loaded;
	return {
		held: candidates
			.map(({ rel, text }) => ({ rel, sites: jsdocAnySites(loaded.ts, text) }))
			.filter((f) => f.sites.length > 0),
	};
}

function walkScope(root: string): string[] {
	const out: string[] = [];
	const walk = (rel: string): void => {
		const dir = path.join(root, rel);
		if (!fs.existsSync(dir)) return;
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const name = `${rel}/${entry.name}`;
			if (entry.isDirectory() && entry.name !== "node_modules") walk(name);
			else if (entry.isFile()) out.push(name);
		}
	};
	walk(SCRIPTS);
	const skills = path.join(root, SKILLS);
	if (fs.existsSync(skills))
		for (const entry of fs.readdirSync(skills, { withFileTypes: true }))
			if (entry.isDirectory()) walk(`${SKILLS}/${entry.name}/scripts`);
	return out;
}

function trackedScope(root: string, ctx: Ctx): string[] {
	const r = spawnGitSync(["ls-files", "-z", "--", SCRIPTS, SKILLS], {
		cwd: root,
		encoding: "utf8",
	});
	if (r.status !== 0)
		ctx.broken(`git ls-files would not list ${root}: ${String(r.stderr)}`);
	return String(r.stdout).split("\0").filter(Boolean);
}

const touchedMemo = new WeakMap<Ctx, string[]>();

function touched(ctx: Ctx): string[] {
	const memo = touchedMemo.get(ctx);
	if (memo) return memo;
	const rev = baselineOf(ctx.value("--against", ""));
	const head = ctx.value("--head");
	const diff = ["diff", "--name-only", "--no-renames", "--diff-filter=d", "-z"];
	const args = head ? [...diff, rev, head] : [...diff, "--cached", rev];
	const r = spawnGitSync(args, { cwd: worktreeRoot(), encoding: "utf8" });
	if (r.status !== 0)
		ctx.broken(
			`git diff would not name the touched files: ${String(r.stderr)}`,
		);
	const files = String(r.stdout).split("\0").filter(inScope);
	touchedMemo.set(ctx, files);
	return files;
}

function didNotRun(ctx: Ctx, why: string): CheckResult {
	const line = `did not run: ${why}`;
	ctx.warn("TYPESCRIPT-ABSENT", line);
	ctx.say(line);
	return { noun: "run(s) skipped" };
}

function siteLine(rel: string, site: Site): string {
	return `${rel}:${site.line} \`${site.annotation}\``;
}

function parseSites(finding: unknown): { file: string; sites: Site[] } | null {
	if (typeof finding !== "object" || finding === null) return null;
	const file: unknown = Reflect.get(finding, "file");
	const sites: unknown = Reflect.get(finding, "sites");
	if (typeof file !== "string" || !Array.isArray(sites)) return null;
	const read: Site[] = [];
	for (const s of sites as unknown[]) {
		if (typeof s !== "object" || s === null) return null;
		const line: unknown = Reflect.get(s, "line");
		const annotation: unknown = Reflect.get(s, "annotation");
		const owner: unknown = Reflect.get(s, "owner");
		if (
			typeof line !== "number" ||
			typeof annotation !== "string" ||
			typeof owner !== "string"
		)
			return null;
		read.push({ line, annotation, owner });
	}
	return { file, sites: read };
}

const PAIRINGS: ((a: Site, b: Site) => boolean)[] = [
	(a, b) => a.owner === b.owner && a.line === b.line,
	(a, b) => a.owner === b.owner,
	() => true,
];

function addedSites(staged: Site[], base: Site[]): Site[] {
	const held = [...base];
	let left = staged;
	for (const pairs of PAIRINGS)
		left = left.filter((s) => {
			const at = held.findIndex(
				(b) => b.annotation === s.annotation && pairs(s, b),
			);
			if (at >= 0) held.splice(at, 1);
			return at < 0;
		});
	return left;
}

function sitesByFile(
	ctx: Ctx,
	envelope: Record<string, unknown> | undefined,
): Map<string, Site[]> {
	const out = new Map<string, Site[]>();
	const findings: unknown = envelope?.findings;
	for (const f of Array.isArray(findings) ? (findings as unknown[]) : []) {
		const read = parseSites(f);
		if (!read)
			ctx.broken(
				`a parent's finding carries no readable sites: ${JSON.stringify(f)}`,
			);
		out.set(read.file, read.sites);
	}
	return out;
}

function namedSites(rel: string, sites: Site[]): string {
	const counts = new Map<string, number>();
	for (const s of sites) {
		const named = siteLine(rel, s);
		counts.set(named, (counts.get(named) ?? 0) + 1);
	}
	return [...counts]
		.map(([named, n]) => (n > 1 ? `${named} ×${n}` : named))
		.join(", ");
}

function settle(
	ctx: Ctx,
	added: FaultItem[],
	{ baseline, others }: Sides,
): { refuse: FaultItem[]; remedy: string[] } {
	const parents = [baseline, ...others.map((o) => o.envelope)].map((e) =>
		sitesByFile(ctx, e),
	);
	const refuse = added.flatMap((f) => {
		const read = parseSites(f.item);
		if (!read)
			ctx.broken(`a staged finding carries no readable sites: ${f.line}`);
		const against = parents.map((p) => {
			const had = p.get(read.file) ?? [];
			return {
				had: had.length,
				sites: new Set(addedSites(read.sites, had)),
			};
		});
		const sites = read.sites.filter((s) =>
			against.every((a) => a.sites.has(s)),
		);
		if (sites.length === 0) return [];
		const before = Math.max(...against.map((a) => a.had));
		return [
			{
				...f,
				line: `${f.key}: ${read.file} goes from ${before} to ${read.sites.length} JSDoc \`any\`, adding ${namedSites(read.file, sites)}.`,
			},
		];
	});
	return { refuse, remedy: [REMEDY] };
}

export const SPEC: CheckSpec = {
	name: "jsdoc-any",
	usage:
		"node check-jsdoc-any.mts [--list] [--root <dir>] [--against <rev>] [--head <rev>] [--json]",
	valueFlags: ["--root"],
	flags: [LIST],
	against: {
		profile: "jsdoc-any",
		materialise: "blobs",
		pathspecs: (ctx) => touched(ctx),
		settle,
		refuse(ctx) {
			if (touched(ctx).length === 0)
				ctx.skip(
					"no in-scope .js file is touched, so there is nothing to count.",
				);
			const found = resolveHostPackage("typescript", import.meta.dirname);
			return found.ok ? undefined : didNotRun(ctx, found.message);
		},
	},
	run(ctx: Ctx) {
		const given = ctx.value("--root");
		const root = path.resolve(given ?? worktreeRoot());
		const resolved = resolveHostPackage("typescript", import.meta.dirname);
		if (!resolved.ok) return didNotRun(ctx, resolved.message);
		const listing = ctx.has(LIST);
		const files = (given ? walkScope(root) : trackedScope(root, ctx))
			.filter(inScope)
			.sort();
		const found = heldSites(root, files);
		if ("message" in found) return didNotRun(ctx, found.message);
		let total = 0;
		for (const { rel, sites } of found.held) {
			total += sites.length;
			const message = `${rel} carries ${sites.length} JSDoc \`any\`: ${sites.map((s) => siteLine(rel, s)).join(", ")}. ${REMEDY}`;
			const data = { file: rel, count: sites.length, sites };
			if (listing) ctx.warn("JSDOC-ANY", message, data);
			else ctx.fail("JSDOC-ANY", message, data);
			if (listing)
				for (const site of sites) ctx.say(`  ${siteLine(rel, site)}`);
		}
		if (listing)
			ctx.say(
				`${total} JSDoc \`any\` in ${files.length} in-scope .js file(s).`,
			);
		return {
			okLine: `no JSDoc \`any\` in ${files.length} in-scope .js file(s).`,
			noun: "JSDoc `any` annotation(s) in .js",
			count: total,
			data: { files: files.length, total },
		};
	},
};

if (import.meta.main) runCheck(SPEC);
