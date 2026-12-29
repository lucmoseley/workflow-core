import { isBuiltin } from "node:module";
import path from "node:path";
import type * as Ts from "typescript";

type Typescript = typeof Ts;

type LoadKind = "untyped" | "hand-shaped" | "mismatched" | "extensionless";

interface LoadFinding {
	readonly line: number;
	readonly kind: LoadKind;
	readonly spec: string;
	readonly module: string;
	readonly builtin: boolean;
	readonly text: string;
	readonly nth: number;
}

// guess, workflow-core#6160: a finding's load text stays on one terminal line.
const TEXT_MAX = 160;

const CREATE_REQUIRE = "createRequire";

const isRelative = (spec: string) =>
	spec.startsWith("./") || spec.startsWith("../");

const EXTENSIONS = new Set([
	".js",
	".mjs",
	".cjs",
	".ts",
	".mts",
	".cts",
	".jsx",
	".tsx",
	".json",
	".node",
]);

const isExtensionless = (spec: string) =>
	(isRelative(spec) || spec === "." || spec === "..") &&
	!EXTENSIONS.has(path.posix.extname(spec));

function moduleOf(rel: string, spec: string): string {
	if (isBuiltin(spec)) return spec.startsWith("node:") ? spec : `node:${spec}`;
	return path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec));
}

const oneLine = (text: string) => {
	const flat = text.replace(/\s+/g, " ").trim().replace(/;$/, "");
	return flat.length > TEXT_MAX ? `${flat.slice(0, TEXT_MAX - 1)}…` : flat;
};

function unwrapParens(ts: Typescript, node: Ts.Node): Ts.Node {
	let at = node;
	while (ts.isParenthesizedExpression(at)) at = at.expression;
	return at;
}

function createRequireNames(ts: Typescript, file: Ts.SourceFile): Set<string> {
	const names = new Set([CREATE_REQUIRE]);
	for (const statement of file.statements) {
		if (
			!ts.isImportDeclaration(statement) ||
			!ts.isStringLiteral(statement.moduleSpecifier) ||
			!["node:module", "module"].includes(statement.moduleSpecifier.text)
		)
			continue;
		const bindings = statement.importClause?.namedBindings;
		if (!bindings || !ts.isNamedImports(bindings)) continue;
		for (const element of bindings.elements)
			if ((element.propertyName ?? element.name).text === CREATE_REQUIRE)
				names.add(element.name.text);
	}
	return names;
}

function isCreateRequireCall(
	ts: Typescript,
	node: Ts.Node,
	creators: Set<string>,
): boolean {
	if (!ts.isCallExpression(node)) return false;
	const callee = node.expression;
	if (ts.isIdentifier(callee)) return creators.has(callee.text);
	return (
		ts.isPropertyAccessExpression(callee) && callee.name.text === CREATE_REQUIRE
	);
}

function requireNames(
	ts: Typescript,
	file: Ts.SourceFile,
	creators: Set<string>,
): Set<string> {
	const names = new Set(["require"]);
	const boundBy = (node: Ts.Node) => {
		if (ts.isVariableDeclaration(node))
			return { name: node.name, value: node.initializer };
		if (
			ts.isBinaryExpression(node) &&
			node.operatorToken.kind === ts.SyntaxKind.EqualsToken
		)
			return { name: node.left, value: node.right };
		return null;
	};
	const visit = (node: Ts.Node) => {
		const bound = boundBy(node);
		if (
			bound?.value &&
			ts.isIdentifier(bound.name) &&
			isCreateRequireCall(ts, unwrapParens(ts, bound.value), creators)
		)
			names.add(bound.name.text);
		ts.forEachChild(node, visit);
	};
	visit(file);
	return names;
}

function typeofImportPath(
	ts: Typescript,
	type: Ts.TypeNode | undefined,
): string | null {
	if (!type || !ts.isImportTypeNode(type) || !type.isTypeOf) return null;
	if (type.qualifier || type.typeArguments) return null;
	const arg = type.argument;
	if (!ts.isLiteralTypeNode(arg) || !ts.isStringLiteral(arg.literal))
		return null;
	return arg.literal.text;
}

function statementOf(ts: Typescript, decl: Ts.VariableDeclaration): Ts.Node {
	const list = decl.parent;
	if (!ts.isVariableDeclarationList(list) || list.declarations.length !== 1)
		return decl;
	return ts.isVariableStatement(list.parent) ? list.parent : decl;
}

function judgeLoad(
	ts: Typescript,
	call: Ts.CallExpression,
	spec: string,
): { kind: LoadKind | null; site: Ts.Node } {
	let child: Ts.Node = call;
	let parent = call.parent;
	while (ts.isParenthesizedExpression(parent)) {
		child = parent;
		parent = parent.parent;
	}
	if (
		ts.isAsExpression(parent) ||
		ts.isTypeAssertionExpression(parent) ||
		ts.isSatisfiesExpression(parent)
	) {
		const decl = parent.parent;
		const site =
			ts.isVariableDeclaration(decl) && decl.initializer === parent
				? statementOf(ts, decl)
				: parent;
		return { kind: "hand-shaped", site };
	}
	if (!ts.isVariableDeclaration(parent) || parent.initializer !== child)
		return { kind: "untyped", site: call };
	const site = statementOf(ts, parent);
	if (!parent.type) return { kind: "untyped", site };
	const typed = typeofImportPath(ts, parent.type);
	if (typed === null) return { kind: "hand-shaped", site };
	if (typed !== spec) return { kind: "mismatched", site };
	return { kind: null, site };
}

function governedSpec(
	ts: Typescript,
	node: Ts.Node,
	names: Set<string>,
	creators: Set<string>,
): string | null {
	if (!ts.isCallExpression(node) || node.arguments.length !== 1) return null;
	const callee = unwrapParens(ts, node.expression);
	const loads = ts.isIdentifier(callee)
		? names.has(callee.text)
		: isCreateRequireCall(ts, callee, creators);
	if (!loads) return null;
	const arg = node.arguments[0];
	if (
		!arg ||
		!(ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))
	)
		return null;
	return isBuiltin(arg.text) || isRelative(arg.text) ? arg.text : null;
}

const isDirectory = (spec: string) =>
	spec === "." || spec === ".." || spec.endsWith("/");

const spelledForm = (spec: string) => {
	if (!isExtensionless(spec)) return spec;
	return isDirectory(spec)
		? `${spec.replace(/\/$/, "")}/index.<ext>`
		: `${spec}.<ext>`;
};

function loadSpecifier(
	ts: Typescript,
	node: Ts.Node,
	governed: string | null,
): { spec: string; site: Ts.Node } | null {
	if (
		(ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
		node.moduleSpecifier &&
		ts.isStringLiteral(node.moduleSpecifier)
	)
		return { spec: node.moduleSpecifier.text, site: node };
	if (
		ts.isImportTypeNode(node) &&
		ts.isLiteralTypeNode(node.argument) &&
		ts.isStringLiteral(node.argument.literal)
	)
		return { spec: node.argument.literal.text, site: node };
	if (!ts.isCallExpression(node)) return null;
	const arg = node.arguments[0];
	if (!arg || !ts.isStringLiteralLike(arg)) return null;
	if (node.expression.kind === ts.SyntaxKind.ImportKeyword)
		return { spec: arg.text, site: node };
	return governed === null ? null : { spec: governed, site: node };
}

export function moduleLoadFindings(
	ts: Typescript,
	rel: string,
	source: string,
): LoadFinding[] {
	const file = ts.createSourceFile(
		rel,
		source,
		ts.ScriptTarget.Latest,
		true,
		ts.ScriptKind.TS,
	);
	const creators = createRequireNames(ts, file);
	const names = requireNames(ts, file, creators);
	const out: LoadFinding[] = [];
	const seen = new Map<string, number>();
	const record = (kind: LoadKind, spec: string, site: Ts.Node) => {
		const text = oneLine(site.getText(file));
		const key = JSON.stringify([kind, spec, text]);
		const nth = seen.get(key) ?? 0;
		seen.set(key, nth + 1);
		const at = file.getLineAndCharacterOfPosition(site.getStart(file));
		out.push({
			line: at.line + 1,
			kind,
			spec,
			module: moduleOf(rel, spec),
			builtin: isBuiltin(spec),
			text,
			nth,
		});
	};
	const visit = (node: Ts.Node) => {
		const spec = governedSpec(ts, node, names, creators);
		if (spec !== null && ts.isCallExpression(node)) {
			const judged = judgeLoad(ts, node, spec);
			const kind = isBuiltin(spec) ? "untyped" : judged.kind;
			if (kind) record(kind, spec, judged.site);
		}
		const load = loadSpecifier(ts, node, spec);
		if (load && isExtensionless(load.spec))
			record("extensionless", load.spec, load.site);
		ts.forEachChild(node, visit);
	};
	visit(file);
	return out;
}

const TYPED_REQUIRE_CONDITIONS =
	"it patches an export another CommonJS file reads, shares module state with a CommonJS file that `require`s the same module, or clears or reads `require.cache`";

export function remedyFor(f: LoadFinding): string {
	const spec = spelledForm(f.spec);
	if (f.kind === "extensionless")
		return isDirectory(f.spec)
			? `spell the directory's index file, \`"${spec}"\`, <ext> being its own extension`
			: `write \`"${spec}"\`, <ext> being the loaded file's own extension, or \`"${f.spec}/index.<ext>"\` where \`${f.spec}\` is a directory`;
	if (f.builtin)
		return `write \`import … from "${f.module}"\`: a builtin has no CommonJS-instance case`;
	return `write a named \`import { … } from "${spec}"\`, or \`const x: typeof import("${spec}") = require("${spec}")\` only where the file needs Node's CommonJS instance: ${TYPED_REQUIRE_CONDITIONS}`;
}

const KIND_SAYS: Record<LoadKind, string> = {
	untyped: "loads it untyped, so tsc checks no call into it",
	"hand-shaped":
		"types the load with a hand-written shape or an `as` cast, which can drift from the module",
	mismatched:
		"annotates it with a `typeof import(...)` naming a different path from the `require`",
	extensionless:
		"names a relative module without the file extension §X12 has it spell",
};

const BUILTIN_SAYS = "loads a Node builtin by `require`, typed or not";

export const kindSays = (f: LoadFinding): string =>
	f.builtin ? BUILTIN_SAYS : KIND_SAYS[f.kind];
