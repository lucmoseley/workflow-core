const path = require("node:path");
const { isBuiltin } = require("node:module");

/** @typedef {typeof import("typescript")} Ts */
/** @typedef {import("typescript").Node} Node */
/** @typedef {"untyped" | "hand-shaped" | "mismatched"} LoadKind */
/**
 * @typedef {object} LoadFinding
 * @property {number} line
 * @property {LoadKind} kind
 * @property {string} spec
 * @property {string} module
 * @property {boolean} builtin
 * @property {string} text
 * @property {number} nth
 */

// guess, #6160: a finding's load text stays on one terminal line.
const TEXT_MAX = 160;

/** @param {string} spec */
const isRelative = (spec) => spec.startsWith("./") || spec.startsWith("../");

/**
 * @param {string} rel
 * @param {string} spec
 * @returns {string}
 */
function moduleOf(rel, spec) {
	if (isBuiltin(spec)) return spec.startsWith("node:") ? spec : `node:${spec}`;
	return path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec));
}

/** @param {string} text */
const oneLine = (text) => {
	const flat = text.replace(/\s+/g, " ").trim().replace(/;$/, "");
	return flat.length > TEXT_MAX ? `${flat.slice(0, TEXT_MAX - 1)}…` : flat;
};

/**
 * @param {Ts} ts
 * @param {Node} node
 * @returns {boolean}
 */
function isCreateRequireCall(ts, node) {
	if (!ts.isCallExpression(node)) return false;
	const callee = node.expression;
	if (ts.isIdentifier(callee)) return callee.text === "createRequire";
	return (
		ts.isPropertyAccessExpression(callee) &&
		callee.name.text === "createRequire"
	);
}

/**
 * @param {Ts} ts
 * @param {Node} node
 * @returns {Node}
 */
function unwrapParens(ts, node) {
	let at = node;
	while (ts.isParenthesizedExpression(at)) at = at.expression;
	return at;
}

/**
 * @param {Ts} ts
 * @param {import("typescript").SourceFile} file
 * @returns {Set<string>}
 */
function requireNames(ts, file) {
	const names = new Set(["require"]);
	/** @param {Node} node */
	const visit = (node) => {
		if (
			ts.isVariableDeclaration(node) &&
			ts.isIdentifier(node.name) &&
			node.initializer &&
			isCreateRequireCall(ts, unwrapParens(ts, node.initializer))
		)
			names.add(node.name.text);
		ts.forEachChild(node, visit);
	};
	visit(file);
	return names;
}

/**
 * @param {Ts} ts
 * @param {import("typescript").TypeNode | undefined} type
 * @returns {string | null}
 */
function typeofImportPath(ts, type) {
	if (!type || !ts.isImportTypeNode(type) || !type.isTypeOf) return null;
	const arg = type.argument;
	if (!ts.isLiteralTypeNode(arg) || !ts.isStringLiteral(arg.literal))
		return null;
	return arg.literal.text;
}

/**
 * @param {Ts} ts
 * @param {import("typescript").VariableDeclaration} decl
 * @returns {Node}
 */
function statementOf(ts, decl) {
	const list = decl.parent;
	if (!ts.isVariableDeclarationList(list) || list.declarations.length !== 1)
		return decl;
	return ts.isVariableStatement(list.parent) ? list.parent : decl;
}

/**
 * @param {Ts} ts
 * @param {import("typescript").CallExpression} call
 * @param {string} spec
 * @returns {{ kind: LoadKind | null, site: Node }}
 */
function judgeLoad(ts, call, spec) {
	let child = /** @type {Node} */ (call);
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

/**
 * @param {Ts} ts
 * @param {Node} node
 * @param {Set<string>} names
 * @returns {string | null}
 */
function governedSpec(ts, node, names) {
	if (!ts.isCallExpression(node) || node.arguments.length !== 1) return null;
	const callee = unwrapParens(ts, node.expression);
	const loads = ts.isIdentifier(callee)
		? names.has(callee.text)
		: isCreateRequireCall(ts, callee);
	if (!loads) return null;
	const arg = node.arguments[0];
	if (
		!arg ||
		!(ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))
	)
		return null;
	return isBuiltin(arg.text) || isRelative(arg.text) ? arg.text : null;
}

/**
 * @param {Ts} ts
 * @param {string} rel
 * @param {string} source
 * @returns {LoadFinding[]}
 */
function moduleLoadFindings(ts, rel, source) {
	const file = ts.createSourceFile(
		rel,
		source,
		ts.ScriptTarget.Latest,
		true,
		ts.ScriptKind.TS,
	);
	const names = requireNames(ts, file);
	/** @type {LoadFinding[]} */
	const out = [];
	/** @type {Map<string, number>} */
	const seen = new Map();
	/** @param {Node} node */
	const visit = (node) => {
		const spec = governedSpec(ts, node, names);
		if (spec !== null && ts.isCallExpression(node)) {
			const builtin = isBuiltin(spec);
			const judged = judgeLoad(ts, node, spec);
			const kind = builtin ? "untyped" : judged.kind;
			if (kind) {
				const text = oneLine(judged.site.getText(file));
				const key = JSON.stringify([kind, spec, text]);
				const nth = seen.get(key) ?? 0;
				seen.set(key, nth + 1);
				const at = file.getLineAndCharacterOfPosition(
					judged.site.getStart(file),
				);
				out.push({
					line: at.line + 1,
					kind,
					spec,
					module: moduleOf(rel, spec),
					builtin,
					text,
					nth,
				});
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(file);
	return out;
}

const TYPED_REQUIRE_CONDITIONS =
	"it patches an export another CommonJS file reads, shares module state with a CommonJS file that `require`s the same module, or clears or reads `require.cache`";

/**
 * @param {LoadFinding} f
 * @returns {string}
 */
function remedyFor(f) {
	if (f.builtin)
		return `write \`import … from "${f.module}"\`: a builtin has no CommonJS-instance case`;
	return `write a named \`import { … } from "${f.spec}"\`, or \`const x: typeof import("${f.spec}") = require("${f.spec}")\` only where the file needs Node's CommonJS instance: ${TYPED_REQUIRE_CONDITIONS}`;
}

/** @type {Record<LoadKind, string>} */
const KIND_SAYS = {
	untyped: "loads it untyped, so tsc checks no call into it",
	"hand-shaped":
		"types the load with a hand-written shape or an `as` cast, which can drift from the module",
	mismatched:
		"annotates it with a `typeof import(...)` naming a different path from the `require`",
};

/**
 * @param {LoadFinding} f
 * @returns {string}
 */
const kindSays = (f) => KIND_SAYS[f.kind];

module.exports = {
	kindSays,
	moduleLoadFindings,
	remedyFor,
};
