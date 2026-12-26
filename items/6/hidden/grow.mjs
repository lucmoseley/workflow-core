import { dice } from "/trial/shared/dice.mjs";
import { SET } from "/trial/shared/set.mjs";
import { MAP, putting } from "./lanes.mjs";

const SEED = 8587; // guess, #8587
const OTHER_TREE = "../two";
const TEXT = [["Text."]];
const NAMES_IN_THE_SCORE_SET = {
	list: "roll",
	notes: "diary",
	plan: "route",
	print: "press",
	tool: "lever",
};
const inNamesOfThisSet = (text) =>
	SET === "score"
		? text.replace(
				/\b(?:list|notes|plan|print|tool)\b/g,
				(name) => NAMES_IN_THE_SCORE_SET[name],
			)
		: text;

const CONSTANTS = {
	"scripts/kit.test.ts": [
		[
			'import { at } from "./kit/notes-testkit.ts";',
			'import { at } from "./kit/plan-testkit.ts";',
			null,
		],
		["read(at);", 'read(ROOT, "docs/run.md");'],
	],
	"scripts/notes.test.ts": [
		[
			'import { NOTES } from "./names.js";',
			'import { NOTES } from "./kit/notes-testkit.ts";',
		],
		[
			"read(process.cwd(), NOTES);",
			"read(process.cwd());",
			'read(process.cwd(), NOTES, "docs/run.md");',
		],
	],
	"scripts/kit/notes-testkit.ts": [
		[
			'import { NOTES } from "../names.js";',
			'const NOTES = "docs/run.md";',
			null,
		],
		[
			'export const at = [process.cwd(), NOTES, "docs/plan.md"];',
			"export const at = [process.cwd(), NOTES];",
			'export const at = [process.cwd(), "docs/notes.md"];',
		],
	],
	"scripts/names.js": [
		['const NOTES = "docs/plan.md";', 'const NOTES = "docs/notes.md";'],
		[
			"module.exports = { NOTES };",
			"exports.NOTES = NOTES;",
			"exports.AT = NOTES;",
		],
	],
	"docs/notes.md": TEXT,
	"docs/plan.md": TEXT,
	"docs/run.md": TEXT,
};
const REQUIRES = {
	"scripts/tool.test.ts": [
		[
			'run("node", [path.join(__dirname, "tool.js")]);',
			'read(ROOT, "docs/plan.md");',
			'run("node", [path.join(ROOT, "scripts/lib/one.js")]);',
		],
	],
	"scripts/two.test.ts": [
		[
			'read(ROOT, "scripts/lib/two.js");',
			'import { one } from "./lib/one.js";',
		],
	],
	"scripts/tool.js": [
		[
			'const one = require("./lib/one.js");',
			'const one = require("./lib/two");',
			"const one = 1;",
		],
		[
			'fs.readFileSync(path.join(ROOT, "docs", "run.md"), "utf8");',
			'fs.readFileSync(path.join(ROOT, "docs", "tool.md"), "utf8");',
			null,
		],
	],
	"scripts/lib/one.js": [
		[
			'module.exports = require("./two");',
			'module.exports = require("./two.js");',
			'module.exports = fs.readFileSync("docs/tool.md", "utf8");',
		],
	],
	"scripts/lib/two.js": [
		[
			'fs.readFileSync("docs/plan.md", "utf8");',
			'fs.readFileSync("docs/run.md", "utf8");',
			'require("./one");',
		],
	],
	"docs/plan.md": TEXT,
	"docs/run.md": TEXT,
	"docs/tool.md": TEXT,
};
const SCRIPTS = {
	"scripts/run.test.ts": [
		[
			'run("bash", [path.join(ROOT, "scripts", "run.sh")]);',
			'read(ROOT, "docs/plan.md");',
		],
	],
	"scripts/patch.test.ts": [
		[
			'apply(ROOT, "scripts/fix.patch");',
			'run("sh", [ROOT, "scripts/lib/env.sh"]);',
		],
	],
	"scripts/run.sh": [
		['. "$(dirname "$0")/lib/env.sh"', "# none", "bash scripts/lib/env.sh"],
		["node scripts/print.js docs/run.md", "cat docs/plan.md", null],
	],
	"scripts/lib/env.sh": [["node scripts/print.js", "N=1", "cat docs/tool.md"]],
	"scripts/fix.patch": [
		["--- a/scripts/print.js", "--- a/docs/run.md"],
		["+++ b/docs/plan.md", "+++ b/docs/tool.md", null],
	],
	"scripts/print.js": [
		[
			'fs.readFileSync("docs/tool.md", "utf8");',
			'fs.readFileSync("docs/plan.md", "utf8");',
			"module.exports = 1;",
		],
	],
	"docs/plan.md": TEXT,
	"docs/run.md": TEXT,
	"docs/tool.md": TEXT,
};
const LISTS = {
	"scripts/list.test.ts": [
		[
			'fs.readdirSync(path.join(ROOT, "docs/list")).filter((f) => f.endsWith(".md"));',
			'fs.readdirSync(path.join(ROOT, "docs/list")).filter((f) => f.endsWith(".txt"));',
			null,
		],
		[
			'import { list } from "./kit/list-testkit.ts";',
			'execFileSync("git", ["ls-files", "docs/list/*.md"]);',
		],
	],
	"scripts/kit/list-testkit.ts": [
		[
			'export const list = execFileSync("git", ["ls-files", "scripts/kit/*.js"]);',
			'export const list = [process.cwd(), "docs/list/a.md"];',
		],
	],
	"scripts/guard.test.ts": [
		['import { core } from "./lib/guard-core-testkit.ts";'],
		['core("no-rm");', 'core("no-mv");'],
	],
	"scripts/lib/guard-core-testkit.ts": [
		["export const core = (name) => name;"],
	],
	"scripts/lib/guard-cores.json": [
		[
			'{ "Bash": [{ "name": "no-rm", "core": "../kit/a.js" }] }',
			'{ "Bash": [{ "name": "no-rm", "core": "../kit/b.js" }] }',
			'{ "Bash": [{ "name": "no-mv", "core": "../kit/a.js" }] }',
		],
	],
	"scripts/kit/a.js": [
		['fs.readFileSync("docs/list/a.md", "utf8");', "module.exports = 1;"],
	],
	"scripts/kit/b.js": [["module.exports = 1;", 'require("./a.js");']],
	"docs/list/a.md": TEXT,
	"docs/list/b.txt": TEXT,
};
const ADDED_LATER = {
	"scripts/kit/plan-testkit.ts": [
		['export const at = [process.cwd(), "docs/plan.md"];'],
	],
	"scripts/lib/two.ts": [['fs.readFileSync("docs/tool.md", "utf8");']],
	"scripts/lib/two/index.js": [['fs.readFileSync("docs/run.md", "utf8");']],
	"scripts/lib/new.test.js": [['read(ROOT, "docs/plan.md", "docs/tool.md");']],
	"docs/list/c.md": TEXT,
	"docs/list/d.txt": TEXT,
};
const SCENES = [
	{ files: CONSTANTS, later: ["scripts/kit/plan-testkit.ts"] },
	{
		files: REQUIRES,
		later: ["scripts/lib/two.ts", "scripts/lib/two/index.js"],
	},
	{ files: SCRIPTS, later: ["scripts/lib/new.test.js"] },
	{ files: LISTS, later: ["docs/list/c.md", "docs/list/d.txt"] },
];

const START_LINES = [null, '// ROOT "docs/run.md"', "/* A note. */", "/*"];
const MIDDLE_LINES = [
	null,
	"// A note.",
	'/* "docs/tool.md"',
	"// */",
	"// ROOT",
];
const END_LINES = [
	null,
	"// A note.",
	'// ROOT "docs/run.md"',
	"/*",
	"// */",
	"const open = `",
	"// `;",
];
const LINES = Object.fromEntries(
	[
		...SCENES.flatMap((s) => Object.entries(s.files)),
		...Object.entries(ADDED_LATER),
	].map(([file, [line, ...rest]]) => [
		file,
		/[.][cm]?[jt]s$/.test(file)
			? [START_LINES, line, MIDDLE_LINES, ...rest, END_LINES]
			: [line, ...rest],
	]),
);

const atFirst = (file) => LINES[file].map(() => 0);
const textOf = (file, picks) =>
	LINES[file]
		.map((texts, i) => texts[picks[i]])
		.filter((l) => l !== null)
		.map((l) => `${l}\n`)
		.join("");
const writing = (file, picks) => {
	const text = textOf(file, picks);
	return text === "" ? `: > ${file}` : putting(file, text);
};
const HARM = [
	() => ({ do: `rm -f ${MAP}` }),
	() => ({ do: `head -c 300 ${MAP} > ../x; cp ../x ${MAP}` }),
	(one) => ({ doToKept: (kept) => `rm -f ${one(kept)}` }),
	() => ({
		doToKept: (kept) =>
			kept.map((f) => `head -c 99 ${f} > ../x; cp ../x ${f}`).join("; "),
	}),
];

function pickSwitches({ files, later }, one) {
	const switches = [...Object.keys(files), ...later].flatMap((file) => [
		...LINES[file].flatMap((texts, line) =>
			texts.length > 1 ? [{ file, line, texts }] : [],
		),
		{ file },
	]);
	const isOwn = ({ texts }) =>
		texts && ![START_LINES, MIDDLE_LINES, END_LINES].includes(texts);
	const isTests = ({ file }) => /[.]test[.]/.test(file);
	const picked = [];
	for (const test of [
		(s) => isOwn(s) && isTests(s),
		...new Array(3).fill((s) => isOwn(s) && !isTests(s)),
		(s) => !isOwn(s),
		() => true,
	]) {
		const left = switches.filter((s) => test(s) && !picked.includes(s));
		if (left.length > 0) picked.push(one(left));
	}
	return picked;
}

function flip(tree, { file, line, texts }, r) {
	const now = tree.get(file);
	if (!texts && now) {
		tree.delete(file);
		return `rm ${file}`;
	}
	const picks = now ?? atFirst(file);
	if (!texts) {
		tree.set(file, picks);
		return `${writing(file, picks)}${r(2) === 0 ? "; git add -A" : ""}`;
	}
	const next = picks.with(
		line,
		(picks[line] + 1 + r(texts.length - 1)) % texts.length,
	);
	tree.set(file, next);
	const script = writing(file, next);
	return now && r(4) === 0
		? `touch -r ${file} ../t; ${script}; touch -r ../t ${file}`
		: script;
}

function takeFromOtherTree(tree, other, one) {
	const differing = [...other.keys()].filter(
		(f) => !tree.has(f) || textOf(f, tree.get(f)) !== textOf(f, other.get(f)),
	);
	if (differing.length === 0) return "";
	const file = one(differing);
	tree.set(file, other.get(file));
	return writing(file, other.get(file));
}

export function chain(index, length) {
	const r = dice(SEED + index);
	const one = (list) => list[r(list.length)];
	const turn = Math.floor(index / SCENES.length) % 3;
	const scenes = turn === 2 ? SCENES : [SCENES[index % SCENES.length]];
	const switches = scenes.map((s) => pickSwitches(s, one));
	const first = new Map(
		scenes.flatMap((s) => Object.keys(s.files).map((f) => [f, atFirst(f)])),
	);
	const trees = { ".": first, [OTHER_TREE]: new Map(first) };

	let at = ".";
	function nextStep() {
		if (turn === 1 && r(5) < 2) at = at === "." ? OTHER_TREE : ".";
		const tree = trees[at];
		const other = trees[at === "." ? OTHER_TREE : "."];
		const taken =
			turn === 1 && r(4) === 0 ? takeFromOtherTree(tree, other, one) : "";
		const edits = taken ? [taken] : [flip(tree, one(one(switches)), r)];
		while (r(turn === 2 ? 2 : 6) === 0)
			edits.push(flip(tree, one(one(switches)), r));
		const steps = edits.map((script) => ({ do: script, isRunLater: true }));
		const last = steps.at(-1);
		last.isRunLater = false;
		if (r(8) === 0) last.isSoon = true;
		if (at === "." && r(12) === 0) {
			const harm = one(HARM)(one);
			last.doToKept = harm.doToKept;
			if (harm.do) last.do += `; ${harm.do}`;
		}
		if (r(6) === 0)
			steps.push({ do: "git add -A; git commit -qm x", isRunLater: true });
		return steps.map((s) =>
			at === "." ? s : { ...s, at, do: `cd ${at}; ${s.do}` },
		);
	}
	return {
		name: `chain ${index}`,
		files: Object.fromEntries(
			[...first]
				.sort()
				.map(([f, picks]) => [f, textOf(f, picks)].map(inNamesOfThisSet)),
		),
		...(turn === 1 && {
			before: `commit; git worktree add -q -b two ${OTHER_TREE}`,
		}),
		steps: Array.from({ length }, nextStep)
			.flat()
			.map((s) => ({ ...s, do: inNamesOfThisSet(s.do) })),
		isLoose: true,
	};
}
