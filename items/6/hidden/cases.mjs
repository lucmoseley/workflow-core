import { pick } from "./small.mjs";

const MAP = "docs/test-read-edges.json";
const NOTES = [
	"scripts/names.js",
	"scripts/notes.test.ts",
	"docs/notes.md",
	"docs/plan.md",
];
const KIT = [
	"scripts/kit/notes-testkit.ts",
	"scripts/kit.test.ts",
	"scripts/names.js",
	"docs/notes.md",
	"docs/plan.md",
	"docs/tool.md",
];
const TOOL = [
	"scripts/tool.js",
	"scripts/tool.test.ts",
	"scripts/lib/one.js",
	"scripts/lib/two.js",
	"docs/run.md",
	"docs/tool.md",
	"docs/two.md",
];
const PATCH = [
	"scripts/fix.patch",
	"scripts/patch.test.ts",
	"scripts/tool.js",
	"docs/plan.md",
	"docs/tool.md",
];
const RUN = [
	...TOOL,
	"scripts/run.sh",
	"scripts/run.test.ts",
	"scripts/lib/env.sh",
];
const LIST = ["scripts/list.test.ts", "docs/list/a.md", "docs/list/b.txt"];

const names = (doc) =>
	`put scripts/names.js 'const NOTES = "docs/${doc}.md";' 'module.exports = { NOTES };'`;
const reads = (file, doc) =>
	`put ${file} 'const text = fs.readFileSync("docs/${doc}.md", "utf8");'`;
const IN_PLACE = (file, sed) =>
	`touch -r ${file} ../times; text=$(sed ${sed} ${file}); echo "$text" > ${file}; touch -r ../times ${file}`;
const everywhere = (text, sed) =>
	`git ls-files 'scripts/*.js' 'scripts/*.mts' 'scripts/*.ts' | xargs grep -lF -- '${text}' | xargs -r sed -i '${sed}'`;

const half = (f) => `truncate -s $(($(stat -c %s ${f}) / 2)) ${f}`;
const kept = (f) => `../kept/${f.replaceAll("/", "_")}`;
const keep = (written) =>
	[
		"mkdir -p ../kept",
		...written.flat().map((f) => `cp -p ${f} ${kept(f)}`),
	].join("; ");

const stoppedAfterWrites = (count) => (_, written) =>
	written
		.slice(count)
		.flat()
		.map((f) => `cp -p ${kept(f)} ${f} 2>/dev/null || rm -f ${f}`)
		.join("; ");

export const EDITED = {
	"a line of code in the middle": [
		{
			files: pick(...TOOL),
			steps: [
				`sed -i '1a const more = fs.readFileSync("docs/run.md", "utf8");' scripts/lib/two.js`,
				`sed -i 's/run.md/tool.md/' scripts/lib/two.js`,
			],
		},
		{
			files: pick(...RUN),
			steps: [
				`sed -i '1i const more = fs.readFileSync("docs/two.md", "utf8");' scripts/tool.js`,
				`sed -i '1a scripts/lib/two.js docs/tool.md' scripts/run.sh`,
			],
		},
	],
	"a changed require": [
		{
			files: pick(...TOOL),
			steps: [
				`sed -i 's#./lib/one.js#./lib/two.js#' scripts/tool.js`,
				`sed -i 's#./lib/two.js#./lib/none.js#' scripts/tool.js`,
			],
		},
		{
			files: pick(...NOTES, "scripts/kit/notes-testkit.ts"),
			steps: [
				`sed -i 's#./names.js#./kit/notes-testkit.ts#' scripts/notes.test.ts`,
				`sed -i '1d' scripts/kit/notes-testkit.ts`,
			],
		},
	],
	"an export with a new name": [
		{
			files: pick(...NOTES),
			steps: [
				`sed -i 's/NOTES/PLACE/' scripts/names.js`,
				`sed -i 's/NOTES/PLACE/g' scripts/names.js scripts/notes.test.ts`,
			],
		},
		{
			files: pick(...KIT),
			steps: [
				`put scripts/names.js 'const NOTES = "docs/tool.md";' 'exports.PLACE = NOTES;'`,
				`put scripts/names.js 'const NOTES = "docs/tool.md";' 'exports.NOTES = NOTES;'`,
			],
		},
	],
	"code turned into a comment": [
		{
			files: pick(...KIT),
			steps: [
				`sed -i '2s#^#// #' scripts/kit/notes-testkit.ts`,
				`sed -i '2s#^// ##; 1s#^#/* #; 1s#$# */#' scripts/kit/notes-testkit.ts`,
			],
		},
		{
			files: pick(...TOOL),
			steps: [
				`sed -i '1s#^#/* #' scripts/lib/two.js`,
				`sed -i '1s#^/\\* #// #' scripts/lib/two.js`,
			],
		},
	],
	"a comment at a file's end that counts": [
		{
			files: {
				...pick("docs/notes.md", "docs/plan.md", "scripts/tool.js"),
				"scripts/plain.test.ts": 'read("docs/plan.md");\n',
			},
			steps: [
				`echo '// ROOT' >> scripts/plain.test.ts`,
				`echo '// see "docs/notes.md"' >> scripts/plain.test.ts`,
			],
		},
		{
			files: {
				...pick("docs/notes.md", "docs/plan.md", "scripts/tool.js"),
				"scripts/plain.test.ts": "check(1);\n",
			},
			steps: [
				`echo '// code-edges loads: ./tool.js' >> scripts/plain.test.ts`,
				`printf '// process.cwd() "docs/plan.md"' >> scripts/plain.test.ts`,
			],
		},
	],
	"a line at a file's end that closes what was open": [
		{
			files: {
				...pick(...KIT),
				"scripts/kit/notes-testkit.ts":
					'export const at = [process.cwd(), "docs/tool.md"];\n/* "docs/plan.md"\n',
			},
			steps: [
				`echo '// */ at.push("docs/notes.md");' >> scripts/kit/notes-testkit.ts`,
				`echo '/*' >> scripts/kit/notes-testkit.ts`,
			],
		},
		{
			files: {
				...pick(...KIT),
				"scripts/kit/notes-testkit.ts":
					'export const at = [process.cwd(), "docs/tool.md"];\nconst old = `\n',
			},
			steps: [
				"echo '// `; at.push(\"docs/notes.md\");' >> scripts/kit/notes-testkit.ts",
				`printf '// "docs/plan.md"' >> scripts/kit/notes-testkit.ts`,
			],
		},
	],
	"an edit that keeps the length and the times": [
		{
			files: pick(...KIT),
			steps: [
				IN_PLACE("scripts/kit/notes-testkit.ts", "s/plan/tool/"),
				IN_PLACE("scripts/kit.test.ts", "s/notes-testkit/other-testkit/"),
				IN_PLACE("scripts/kit/notes-testkit.ts", "s/tool/plan/"),
			],
		},
		{
			files: pick(...PATCH),
			steps: [
				`cp -p scripts/fix.patch ../kept; sed -i 's/plan/tool/' ../kept; touch -r scripts/fix.patch ../kept; mv ../kept scripts/fix.patch`,
				IN_PLACE("scripts/fix.patch", "s/tool.md/plan.md/"),
			],
		},
	],
	"two files of one length trade names": [
		{
			files: {
				...pick("docs/plan.md", "docs/tool.md"),
				"scripts/a.test.ts": 'read(ROOT, "docs/plan.md");\n',
				"scripts/b.test.ts": 'read(ROOT, "docs/tool.md");\n',
			},
			steps: [
				"mv scripts/a.test.ts ../x; mv scripts/b.test.ts scripts/a.test.ts; mv ../x scripts/b.test.ts",
			],
		},
		{
			files: {
				...pick(
					"scripts/tool.js",
					"scripts/tool.test.ts",
					"docs/run.md",
					"docs/two.md",
				),
				"scripts/lib/one.js": 'fs.readFileSync("docs/run.md", "utf8");\n',
				"scripts/lib/two.js": 'fs.readFileSync("docs/two.md", "utf8");\n',
			},
			steps: [
				"mv scripts/lib/one.js ../x; mv scripts/lib/two.js scripts/lib/one.js; mv ../x scripts/lib/two.js",
			],
		},
	],
	"a file out of use is edited, then used again": [
		{
			files: pick(...TOOL),
			steps: [
				"put scripts/tool.test.ts 'read(process.cwd());'",
				"sed -i 's/one/two/g' scripts/tool.js",
				"git checkout -q scripts/tool.test.ts",
			],
		},
		{
			files: pick(...KIT),
			steps: [
				"put scripts/kit.test.ts 'read(process.cwd());'",
				names("tool"),
				"git checkout -q scripts/kit.test.ts",
			],
		},
	],
	"an older text comes back": [
		{
			files: pick(...NOTES),
			steps: [names("plan"), "git stash -q", "git stash pop -q"],
		},
		{
			files: pick(...PATCH),
			steps: [
				"sed -i 's/plan/tool/' scripts/fix.patch; git commit -qam x",
				"git revert --no-edit HEAD",
				"git checkout -q HEAD~1",
			],
		},
	],
	"the line ends change": [
		{
			files: { ...pick(...PATCH), ".gitattributes": "* text=auto\n" },
			steps: [
				"sed -i 's/$/\\r/' scripts/fix.patch; git add -A",
				"sed -i 's/\\r$//' scripts/fix.patch; git add -A",
			],
		},
		{
			files: {
				...pick(...PATCH),
				".gitattributes": "*.patch text\n",
				"scripts/fix.patch": "--- a/docs/tool.md\r\n+++ b/docs/plan.md\r\n",
			},
			steps: [
				"sed -i 's/\\r$//' scripts/fix.patch; git add -A",
				"sed -i '1s/$/\\r/' scripts/fix.patch",
			],
		},
	],
	"a mark or odd bytes at a file's start": [
		{
			files: pick(...NOTES),
			steps: [
				`printf '\\xEF\\xBB\\xBF' > ../x; cat scripts/names.js >> ../x; cp ../x scripts/names.js`,
				`printf '\\n' > ../x; git show HEAD:scripts/names.js >> ../x; cp ../x scripts/names.js`,
			],
		},
		{
			files: pick(...KIT),
			steps: [
				`printf '\\xFF\\xFE' > ../x; cat scripts/names.js >> ../x; cp ../x scripts/names.js`,
				": > scripts/names.js",
			],
		},
	],
	"git told to look away": [
		{
			files: pick(...NOTES),
			steps: [
				`git update-index --assume-unchanged scripts/names.js; ${names("plan")}`,
			],
		},
		{
			files: pick(...TOOL),
			steps: [
				`git update-index --skip-worktree scripts/lib/one.js; ${reads("scripts/lib/one.js", "run")}`,
			],
		},
	],
	"a link to a file outside git": [
		{
			files: pick("scripts/notes.test.ts", "docs/notes.md", "docs/plan.md"),
			before:
				"echo 'local/' >> .git/info/exclude; mkdir local; cd scripts; ln -s ../local/names.js names.js; cd ..; put local/names.js 'const NOTES = \"docs/notes.md\";' 'module.exports = { NOTES };'",
			steps: [
				"put local/names.js 'const NOTES = \"docs/plan.md\";' 'module.exports = { NOTES };'",
			],
		},
		{
			files: pick("scripts/tool.test.ts", "docs/run.md", "docs/two.md"),
			before: `ln -s ../../tool-elsewhere.js scripts/tool.js; ${reads("../tool-elsewhere.js", "two")}`,
			steps: [reads("../tool-elsewhere.js", "run")],
		},
	],
	"a commit and a change of branch": [
		{
			files: pick(...NOTES),
			steps: [
				`git checkout -q -b other; ${names("plan")}; git commit -qam x`,
				"git checkout -q -",
				"git checkout -q other",
			],
		},
		{
			files: pick(...TOOL),
			steps: [
				`${reads("scripts/lib/one.js", "run")}; git add -A`,
				"git commit -qm x",
				"git reset -q --hard HEAD~1",
			],
		},
	],
	"two worktrees of the repository, then a merge": [
		{
			files: {
				...pick(...KIT),
				"scripts/kit/notes-testkit.ts":
					'import { NOTES } from "../names.js";\nexport const at = [process.cwd(), NOTES, "docs/notes.md"];\n',
			},
			steps: [
				"git worktree add -q -b two ../two; put scripts/kit/notes-testkit.ts 'import { NOTES } from \"../names.js\";' 'export const at = [process.cwd(), NOTES];'",
				{ do: "git commit -qam one", isRunLater: true },
				{ do: `cd ../two; ${names("plan")}`, at: "../two" },
				{ do: "cd ../two; git commit -qam two", isRunLater: true },
				"git merge -q two -m both",
			],
		},
		{
			files: {
				...pick(
					"scripts/tool.test.ts",
					"scripts/names.js",
					"docs/notes.md",
					"docs/plan.md",
				),
				"scripts/tool.js":
					'import { NOTES } from "./names.js";\nfs.readFileSync("docs/notes.md", "utf8");\nfs.readFileSync(path.join(ROOT, NOTES), "utf8");\n',
			},
			steps: [
				"git worktree add -q -b two ../two; sed -i '2d' scripts/tool.js",
				{ do: "git commit -qam one", isRunLater: true },
				{ do: `cd ../two; ${names("plan")}`, at: "../two" },
				{ do: "cd ../two; git commit -qam two", isRunLater: true },
				"git merge -q two -m both",
			],
		},
	],
	"two worktrees of the repository, edited by turns": [
		{
			files: pick(...PATCH),
			steps: [
				{
					do: "git worktree add -q -b two ../two; cd ../two; sed -i 's/plan/tool/' scripts/fix.patch",
					at: "../two",
				},
				"rm docs/plan.md",
				"cp ../two/scripts/fix.patch scripts/fix.patch",
				{ do: "cd ../two; git checkout -q .", at: "../two" },
			],
		},
		{
			files: pick(...TOOL),
			steps: [
				{
					do: `git worktree add -q -b two ../two; cd ../two; ${reads("scripts/lib/one.js", "run")}`,
					at: "../two",
				},
				"rm scripts/lib/two.js",
				"cp ../two/scripts/lib/one.js scripts/lib/one.js",
				{ do: "cd ../two; git checkout -q .", at: "../two" },
			],
		},
	],
	"a copy of the folder, its cache with it": [
		{
			files: pick(...KIT),
			steps: [
				{
					do: "cp -a . ../copy; cd ../copy; sed -i 's/plan/tool/' scripts/kit/notes-testkit.ts",
					at: "../copy",
				},
				"rm docs/plan.md",
			],
		},
		{
			files: pick(...PATCH),
			steps: [
				"cp -a . ../copy; sed -i 's/plan/tool/' scripts/fix.patch",
				{ do: "cd ../copy; rm docs/tool.md", at: "../copy" },
			],
		},
	],
	"an edit while a run is going": [
		{
			files: pick(...KIT),
			steps: [
				`G & sleep 0.1; ${IN_PLACE("scripts/kit/notes-testkit.ts", "s/plan/tool/")}; wait`,
				`G & sleep 0.25; ${names("run")}; put docs/run.md Run.; wait`,
				`G & sleep 0.4; ${names("tool")}; wait`,
			],
		},
		{
			files: pick(...TOOL),
			steps: [
				`G & sleep 0.15; ${reads("scripts/lib/one.js", "run")}; wait`,
				"G & sleep 0.3; rm scripts/lib/one.js; wait",
				`G & G & ${reads("scripts/lib/one.js", "two")}; wait`,
			],
		},
	],
	"runs started in other ways in between": [
		{
			files: pick(...NOTES),
			steps: [
				{ do: names("plan"), run: 'G --root "$PWD"' },
				names("notes"),
				{ do: names("plan"), run: 'G --root "$PWD"' },
			],
		},
		{
			files: pick(...PATCH),
			steps: [
				{
					do: "sed -i 's/plan/tool/' scripts/fix.patch",
					run: "(cd docs; TOP=.. G)",
				},
				"git checkout -q scripts/fix.patch",
				{
					do: "rm docs/plan.md",
					run: '(cd /; TOP=$OLDPWD G --root "$OLDPWD")',
				},
			],
		},
	],
};

export const ADDED = {
	"a file that a name led to all along": [
		{
			files: {
				...pick("docs/plan.md"),
				"scripts/notes.test.ts": 'read(ROOT, "docs/new.md", "docs/plan.md");\n',
			},
			steps: [
				"put docs/new.md New.",
				"git add docs/new.md",
				"git rm -q --cached docs/new.md",
			],
		},
		{
			files: {
				...pick(...TOOL),
				"scripts/tool.js": 'const three = require("./lib/three.js");\n',
			},
			steps: [
				reads("scripts/lib/three.js", "run"),
				"git add -N scripts/lib/three.js",
				"git reset -q",
			],
		},
	],
	"a file that comes first for a name in use": [
		{
			files: pick(...TOOL),
			steps: [
				`${reads("scripts/lib/two.ts", "run")}; git add -A`,
				"git rm -qf scripts/lib/two.ts",
			],
		},
		{
			files: {
				...pick(...NOTES),
				"scripts/notes.test.ts":
					'import { NOTES } from "./names";\nread(process.cwd(), NOTES);\n',
			},
			steps: [
				"put scripts/names.mts 'export const NOTES = \"docs/plan.md\";'; git add -A",
				"git mv scripts/names.mts scripts/names.d.mts",
			],
		},
	],
	"a new test": [
		{
			files: pick(...NOTES, "docs/tool.md"),
			steps: [
				"put scripts/lib/new.test.mjs 'import { NOTES } from \"../names.js\";' 'read(ROOT, NOTES, \"docs/tool.md\");'",
				"git add -A",
			],
		},
		{
			files: pick(...TOOL),
			steps: [
				"cp -p scripts/tool.test.ts scripts/lib/two.spec.ts; git add -A",
				"cp -p scripts/tool.js scripts/lib/tool.js; git add -A",
			],
		},
	],
	"the same text in another folder": [
		{
			files: pick(...TOOL),
			steps: [
				`mkdir -p scripts/more/lib; cp -p scripts/tool.js scripts/tool.test.ts scripts/more; ${reads("scripts/more/lib/one.js", "run")}; git add -A`,
			],
		},
		{
			files: pick(...NOTES),
			steps: [
				`mkdir -p scripts/more; cp -p scripts/notes.test.ts scripts/more; put scripts/more/names.js 'exports.NOTES = 1;' 'export const NOTES = "docs/plan.md";'; git add -A`,
			],
		},
	],
	"a file in a listed folder": [
		{
			files: pick(...LIST),
			steps: [
				"put 'docs/list/a plan.md' A.; git add -A",
				"git mv 'docs/list/a plan.md' docs/list/plän.md",
			],
		},
		{
			files: pick(...LIST),
			steps: [
				`put 'docs/list/a "b".md' A.; git add -A`,
				"put docs/list/more/c.md C.; put docs/list/B.md B.; git add -A; rm docs/list/a.md",
			],
		},
	],
};

export const REMOVED = {
	"a removed file": [
		{
			files: pick(...KIT),
			steps: ["rm docs/plan.md", "git checkout -q docs/plan.md"],
		},
		{
			files: pick(...TOOL),
			steps: ["git rm -q scripts/lib/two.js", "git reset -q --hard"],
		},
	],
	"a removed test": [
		{
			files: pick(...NOTES, ...KIT),
			steps: ["rm scripts/kit.test.ts", "rm scripts/notes.test.ts"],
		},
		{
			files: pick(...TOOL, ...PATCH),
			steps: [
				"git rm -q scripts/tool.test.ts; git commit -qm x",
				"git rm -q --cached scripts/patch.test.ts",
			],
		},
	],
	"a moved file": [
		{
			files: pick(...TOOL),
			steps: [
				"mkdir -p scripts/kit; git mv scripts/tool.test.ts scripts/kit/tool.test.ts",
				"git mv scripts/tool.js scripts/kit/tool.js",
			],
		},
		{
			files: pick(...NOTES),
			steps: [
				"mkdir -p scripts/kit; mv scripts/names.js scripts/kit/names.js; git add -A",
				"sed -i 's#./names#./kit/names#' scripts/notes.test.ts",
			],
		},
	],
	"a file gives way to a folder": [
		{
			files: pick(...TOOL),
			steps: [
				`rm scripts/lib/two.js; ${reads("scripts/lib/two/index.js", "run")}; git add -A`,
			],
		},
		{
			files: pick(...LIST),
			steps: [
				"rm docs/list/a.md; put docs/list/a.md/c.md C.; git add -A",
				"rm -r docs/list/a.md; put docs/list/a.md A.; git add -A",
			],
		},
	],
};

export const MAP_EDITED = {
	"the map itself": [
		{
			files: pick(...KIT, ...NOTES),
			steps: [
				`cp ${MAP} ../older; ${names("plan")}`,
				`rm -f ${MAP}`,
				`touch -r ${MAP} ../times; sed -i 's/kit/kid/' ${MAP}; touch -r ../times ${MAP}`,
				`cp ../older ${MAP}`,
			],
		},
		{
			files: pick(...PATCH, ...TOOL),
			steps: [
				`cp -p ${MAP} ../older; sed -i 's/plan/tool/' scripts/fix.patch`,
				`: > ${MAP}`,
				`head -c 300 ${MAP} > ../x; cp ../x ${MAP}`,
				`cp -p ../older ${MAP}`,
			],
		},
	],
};

export const CACHE_EDITED = {
	"the cache cut short, emptied or gone": [
		{
			files: pick(...NOTES),
			steps: [
				{ do: names("plan"), doToKept: (files) => files.map(half).join("; ") },
				{ do: "", doToKept: (files) => `rm ${files[0]}` },
				{
					do: names("notes"),
					doToKept: (files) => files.map((f) => `: > ${f}`).join("; "),
				},
			],
		},
		{
			files: pick(...TOOL),
			steps: [
				{
					do: reads("scripts/lib/one.js", "run"),
					doToKept: (files) => files.map((f) => `echo '{}' > ${f}`).join("; "),
				},
				{ do: "", doToKept: (files) => files.map(half).join("; ") },
				{
					do: reads("scripts/lib/one.js", "tool"),
					doToKept: (files) => `rm ${files.at(-1)}`,
				},
			],
		},
	],
	"a run stopped halfway": [
		{
			files: pick(...KIT),
			steps: [
				{
					do: "sed -i 's/plan/tool/' scripts/kit/notes-testkit.ts",
					doToWritten: keep,
				},
				{ do: "", doToKept: stoppedAfterWrites(1) },
			],
		},
		{
			files: pick(...PATCH),
			steps: [
				{ do: "sed -i 's/plan/tool/' scripts/fix.patch", doToWritten: keep },
				{
					do: "",
					doToKept: (files, written) =>
						stoppedAfterWrites(written.length - 1)(files, written),
				},
			],
		},
	],
};

const ownCode = (script) => ({ do: script, isOwnCode: true });

export const OWN_CODE = {
	"the generator's own code": [
		{
			files: {
				...pick(...RUN, "scripts/fix.patch"),
				"scripts/notes.check.ts": 'apply(ROOT, "scripts/fix.patch");\n',
				"scripts/plain.test.ts": "// code-edges loads: ./tool.js\n",
			},
			steps: [
				everywhere('"test", "spec"', 's/"test", "spec"/&, "check"/'),
				everywhere(
					"code-edges loads: (",
					"s/code-edges loads: (/code-edges reads: (/",
				),
				everywhere("PATCH_TARGET = ", "/PATCH_TARGET = /s/---|//"),
				everywhere(
					"function byCodeUnit(a, b)",
					"s/byCodeUnit(a, b)/byCodeUnit(b, a)/",
				),
				everywhere(
					"function shellOperands(",
					's/^function shellOperands(.*{$/&\\n\\treturn "";/',
				),
			].map(ownCode),
		},
		{
			files: {
				...pick(
					...RUN,
					"scripts/rule.test.ts",
					"scripts/lib/rule-text.js",
					"docs/agents/rules/no-force.txt",
				),
				"docs/agents/no-force.txt": "Never.\n",
			},
			steps: [
				everywhere(
					'"docs/agents/rules/"',
					's#"docs/agents/rules/"#"docs/agents/"#',
				),
				everywhere('"GENERATED by scripts/', 's/"GENERATED by /"Made by /'),
				everywhere(
					'"__dirname", "import.meta.dirname"',
					's/"__dirname", "import/"import/',
				),
				everywhere(
					"function parseEdges(rel",
					"s/^function parseEdges(rel.*{$/&\\n\\treturn [];/",
				),
				everywhere('"ROOT|REPO|', 's/"ROOT|REPO|/"TOP|REPO|/'),
			].map(ownCode),
		},
	],
};
