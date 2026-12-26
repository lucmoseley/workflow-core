import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dice } from "/trial/shared/dice.mjs";
import {
	cutOf,
	GENERATOR,
	lay,
	MAP,
	quoted,
	START,
	shell,
	WORK,
} from "./lanes.mjs";

const SEED = 97; // guess, #8587
const TESTS_KEPT = 8; // guess, #8587
const PATH_IN_QUOTES = /["'`]((?:\.{1,2}|docs|scripts)\/[\w./-]+)["'`]/g;
const LOADED_PATH =
	/\b(?:require\(|from|import\(?)\s*["'`](\.{1,2}\/[\w./-]+)["'`]/g;
const RESOLVED_AS = ["", ".js", ".mts", ".ts", ".cjs", ".mjs"];

const isCode = (f) => /[.][cm]?[jt]s$/.test(f);
const isFile = (f) => fs.statSync(f, { throwIfNoEntry: false })?.isFile();
const inStart = (f) => path.join(START, f);

function namedIn(tree, file, pattern) {
	const text = fs.readFileSync(path.join(tree, file), "utf8");
	return [...text.matchAll(pattern)].flatMap(([, to]) => {
		const from = path.join(to.startsWith(".") ? path.dirname(file) : ".", to);
		return RESOLVED_AS.map((x) => from + x)
			.filter((f) => isFile(path.join(tree, f)))
			.slice(0, 1);
	});
}

function allThatMayLoadWith(first) {
	const all = new Set([first]);
	for (const file of all)
		for (const to of namedIn(WORK, file, LOADED_PATH))
			if (isCode(to)) all.add(to);
	return all;
}

export async function ownModules(lane) {
	const test = "scripts/one.test.ts";
	await lay(lane, WORK, cutOf({ keeps: [] }));
	await shell(
		lane,
		`export NODE_V8_COVERAGE=${lane}/loaded
put ${test} 'read(process.cwd(), "package.json");'; git add -A; G; G
put ${test} 'read(process.cwd(), "biome.json");'; G`,
		{ isLoose: true },
	);
	const own = allThatMayLoadWith(GENERATOR);
	for (const name of fs.readdirSync(`${lane}/loaded`))
		for (const { url } of JSON.parse(
			fs.readFileSync(`${lane}/loaded/${name}`, "utf8"),
		).result)
			if (url.startsWith("file:"))
				own.add(path.relative(`${lane}/repo`, fileURLToPath(url)));
	return own;
}

const namedBy = (file) => namedIn(START, file, PATH_IN_QUOTES);

export function realChain(index, runs, own, { isWhole = false } = {}) {
	const r = dice(SEED + index);
	const one = (list) => list[r(list.length)];
	const readers = Object.entries(
		JSON.parse(fs.readFileSync(inStart(MAP), "utf8")).edges,
	);
	const isUsable = (f) =>
		!own.has(f) &&
		isFile(path.join(WORK, f)) &&
		fs.readFileSync(path.join(WORK, f)).equals(fs.readFileSync(inStart(f)));
	const all = [...new Set(readers.flatMap(([, tests]) => tests))]
		.filter((t) => isCode(t) && isUsable(t))
		.sort();
	const kept = Array.from(
		{ length: TESTS_KEPT },
		() => all.splice(r(all.length), 1)[0],
	).sort();
	const near = new Set(
		readers
			.filter(([, tests]) => tests.some((t) => kept.includes(t)))
			.map(([f]) => f),
	);
	for (const f of kept) for (const to of namedBy(f)) near.add(to);
	for (const f of [...near].filter(isCode))
		for (const to of namedBy(f)) near.add(to);
	const used = [...near]
		.filter((f) => isFile(inStart(f)) && isUsable(f))
		.sort();
	const code = used.filter(isCode);

	const now = new Map();
	const gone = new Set();
	const linesOf = (f) =>
		now.get(f) ?? fs.readFileSync(inStart(f), "utf8").split("\n").slice(0, -1);
	const isTelling = (l) =>
		/require\(|import |["'`][\w./-]*\/|path[.]|readFile/.test(l);
	function lineIn(f) {
		const telling = linesOf(f).flatMap((l, i) => (isTelling(l) ? [i] : []));
		return telling.length > 0 && r(3) > 0 ? one(telling) : r(linesOf(f).length);
	}
	const beside = (f) => {
		const rel = path.relative(path.dirname(f), one(code));
		return rel.startsWith(".") ? rel : `./${rel}`;
	};
	const sed = (f, script, lines) => {
		now.set(f, lines);
		return `sed -i ${quoted(script)} ${f}`;
	};
	const NewLines = [
		(f) => `const more = require("${beside(f)}");`,
		(f) => `import { more } from "${beside(f)}";`,
		() => `const file = path.join(ROOT, "${one(used)}");`,
		() => `const text = fs.readFileSync("${one(used)}", "utf8");`,
		() => `// ROOT "${one(used)}"`,
		() => "/*",
		() => "*/",
		() => "const open = `",
		() => "function more(a) { return a; }",
	];
	const Edits = {
		"a new line": (f) => {
			const [at, line] = [lineIn(f), one(NewLines)(f)];
			return sed(f, `${at + 1}i ${line}`, linesOf(f).toSpliced(at, 0, line));
		},
		"lines gone": (f) => {
			const [at, count] = [lineIn(f), one([1, 1, 5, 30])];
			return sed(
				f,
				`${at + 1},${at + count}d`,
				linesOf(f).toSpliced(at, count),
			);
		},
		"code turned into a comment": (f) => {
			const at = lineIn(f);
			return sed(
				f,
				`${at + 1}s#^#// #`,
				linesOf(f).with(at, `// ${linesOf(f)[at]}`),
			);
		},
		"another path": (f) => {
			const lines = linesOf(f);
			const at = one(
				lines.flatMap((l, i) => (l.match(PATH_IN_QUOTES) ? [i] : [])),
			);
			if (at === undefined) return null;
			const [, was] = lines[at].matchAll(PATH_IN_QUOTES).next().value;
			const to = was.startsWith(".") ? beside(f) : one(used);
			return sed(
				f,
				`${at + 1}s#${was}#${to}#`,
				lines.with(at, lines[at].replace(was, to)),
			);
		},
		"another name": (f) => {
			const names = linesOf(f).flatMap(
				(l) => /^(?:export )?(?:function|const) (\w{4,})/.exec(l)?.[1] ?? [],
			);
			if (names.length === 0) return null;
			const was = new RegExp(`\\b${one(names)}\\b`, "g");
			return sed(
				f,
				`s/${was.source}/&Two/g`,
				linesOf(f).map((l) => l.replaceAll(was, "$&Two")),
			);
		},
		"a comment at the end": (f) => {
			const line = one(["// A note.", "// ROOT", "// */", "// `", "/*"]);
			return sed(f, `$a ${line}`, [...linesOf(f), line]);
		},
		"as it was": () => {
			const f = one([...now.keys(), ...gone].sort());
			if (!f) return null;
			now.delete(f);
			gone.delete(f);
			return `git checkout -q HEAD ${f}`;
		},
		"a file gone": (f) => {
			now.delete(f);
			gone.add(f);
			return one([`rm ${f}`, `git rm -qf ${f}`]);
		},
	};
	const wheel = Object.entries({
		"a new line": 8,
		"lines gone": 4,
		"code turned into a comment": 3,
		"another path": 6,
		"another name": 2,
		"a comment at the end": 3,
		"as it was": 4,
		"a file gone": 2,
	}).flatMap(([name, weight]) => new Array(weight).fill(Edits[name]));
	function nextEdit() {
		while (true) {
			const pool = [code, kept, [...now.keys()].sort()][r(3)].filter(
				(f) => !gone.has(f),
			);
			const script = pool.length > 0 && one(wheel)(one(pool));
			if (script) return script;
		}
	}
	return {
		name: `chain ${index} in the repository's own files`,
		keeps: isWhole ? "all" : kept,
		steps: runs.flatMap((edits) =>
			Array.from({ length: edits }, (_, i) => ({
				do: nextEdit(),
				isRunLater: i + 1 < edits,
			})),
		),
		isLoose: true,
	};
}
