export const SCRIPT = "scripts/check-guard-registry.js";

export const SMALL = String.raw`
git init -qb main; mkdir -p scripts/lib self-plugin/hooks; touch scripts/check-guard-registry.js
printf '%s\n' '<!-- guard-registry:begin -->' '- Stay. **Enforced** (#1): ~scripts/a.sh~ denies.' '- Keep. **Advisory** (#2): ~scripts/b.js~ warns.' '<!-- guard-registry:end -->' | tr '~' '\140' > CLAUDE.md
echo '. "$0/../lib/one.sh"' > scripts/a.sh
echo 'require("./lib/two.js");' > scripts/b.js
echo 'one() { :; }' > scripts/lib/one.sh
echo 'require("./three.js");' > scripts/lib/two.js
echo '// 3' > scripts/lib/three.js
echo '{"hooks":{"PreToolUse":[{"matcher":"Bash","hooks":[{"command":"scripts/a.sh"},{"command":"node scripts/b.js"}]}]}}' > self-plugin/hooks/hooks.json
node $C --review > /dev/null 2>&1; git add -A; git commit -qm x
`;

export const SMALL_ARGS = ["", "--json"];

const RULES_END = "<!-- guard-registry:end -->";
const rules = (...guards) =>
	guards
		.map(
			(g) =>
				`sed -i 's|^${RULES_END}|- Rule for ${g}. **Enforced** (#3): \`${g}\` denies.\\n&|' CLAUDE.md`,
		)
		.join("; ");
const write = (file, ...lines) =>
	`printf '%s\n' ${lines.map((l) => `'${l.replaceAll("'", String.raw`'\''`)}'`).join(" ")} > ${file}`;

export const EDITS = {
	"a library sourced across lines": [
		write("scripts/a.sh", "source", "", '  "$0/../lib/one.sh"'),
		write("scripts/a.sh", "x; .", "", "", "echo lib/one.sh lib/two.sh"),
		`${write("scripts/b.js", 'require("./lib/two.js"); // source', "", "  the text of lib/one.sh")}`,
		write("scripts/a.sh", "source \\", '  "$0/../lib/one.sh"'),
		write("scripts/a.sh", "source", "\t", "", "\t$HOME/lib/one.sh"),
		write("scripts/lib/one.sh", ".", "", "two lib/four.sh"),
	],
	"other spellings of a library": [
		write("scripts/a.sh", "source '$x/lib/one.sh' # . lib/two.sh"),
		write("scripts/a.sh", "# source $x/lib/one.sh", ". $x/lib/one.sh"),
		write("scripts/a.sh", 'here=$0; node "$here/lib/two.js"'),
		write(
			"scripts/a.sh",
			'lib="$here/lib/two.js"',
			'node "$lib" # run it',
			'lib="$here/b.js"',
		),
		write("scripts/a.sh", 'node "$root/scripts/lib/two.js"; node scripts/b.js'),
		write(
			"scripts/b.js",
			"// require('./lib/one.js')",
			"const a = require('./lib/two.js'), b = require(\"./lib/three.js\");",
		),
		write(
			"scripts/b.js",
			"/* require('./lib/two.js') */ import './lib/three.js';",
		),
		write(
			"scripts/b.js",
			"const { x } = require(`./lib/two.js`);",
			"import x from './lib/two.js'",
		),
	],
	"libraries that load each other, or are not there": [
		`echo 'require("./two.js");' >> scripts/lib/three.js`,
		"rm scripts/lib/three.js",
		`${write("scripts/lib/three.js", 'require("./two.js"); require("../b.js");')}; ${write("scripts/lib/two.js", 'require("./three.js");', 'require("./two.js");')}`,
		"rm scripts/lib/one.sh; mkdir scripts/lib/one.sh",
		"rm scripts/a.sh",
		"rm scripts/lib/two.js; ln -s three.js scripts/lib/two.js",
	],
	"two guards that share a library": [
		`${write("scripts/c.js", 'require("./lib/two.js");', "// c")}; ${rules("scripts/c.js")}`,
		`${write("scripts/c.js", 'require("./lib/three.js"); require("./lib/two.js");')}; ${write("scripts/d.js", 'require("./lib/two.js"); require("./lib/three.js");')}; ${rules("scripts/c.js", "scripts/d.js")}`,
		`${write("scripts/c.js", 'require("./b.js"); require("./lib/two.js");')}; echo 'require("./five.js"); require("./two.js");' > scripts/lib/four.js; echo 'require("./lib/four.js");' >> scripts/b.js; echo 5 > scripts/lib/five.js; ${rules("scripts/c.js")}`,
		`echo 'require("./five.js");' > scripts/lib/four.js; echo 'require("./two.js");' > scripts/lib/five.js; ${write("scripts/c.js", 'require("./lib/four.js"); require("./lib/two.js");')}; ${rules("scripts/c.js")}`,
	],
	"files of one name or one text": [
		`mkdir -p tools/lib; cp scripts/b.js tools/b.js; echo 'other' > tools/lib/two.js; ${rules("tools/b.js")}`,
		`cp scripts/b.js scripts/c.js; cp scripts/lib/two.js scripts/lib/three.js; ${rules("scripts/c.js")}`,
		`mkdir -p tools/lib; cp scripts/a.sh tools/a.sh; echo 'two() { :; }' > tools/lib/one.sh; ${rules("tools/a.sh")}`,
		`cp scripts/a.sh scripts/c.js; ${rules("scripts/c.js")}`,
	],
	"many or long files": [
		`for i in $(seq 60); do echo "require('./n$((i+1)).js');" > scripts/lib/n$i.js; done; echo 'require("./n1.js");' >> scripts/lib/three.js`,
		`yes '# a long line of notes' | head -4000 >> scripts/a.sh; echo '. "$0/../lib/two.sh"' >> scripts/a.sh; echo two > scripts/lib/two.sh`,
		`for i in $(seq 50); do echo "exports.x = $i;" > scripts/lib/m$i.js; echo "require('./m$i.js');" >> scripts/lib/two.js; done`,
		`yes '// a long line of notes' | head -5000 >> scripts/lib/three.js`,
	],
	"the registry's text": [
		"sed -i 's/denies/denies, or not/' CLAUDE.md",
		"sed -i 's/Enforced/Unenforced/' CLAUDE.md",
		"sed -i '$d' CLAUDE.md",
		"sed -i 's/^- Keep.*/- Keep. No guard is named./' CLAUDE.md",
		`mkdir -p docs/x; sed 's/a.sh/gone.sh/; s/^- /* /' CLAUDE.md > docs/x/more.md`,
		"cat CLAUDE.md CLAUDE.md > docs.md; mkdir docs; mv docs.md docs/two.md",
		"sed -i 's/$/\\r/' CLAUDE.md",
		"sed -i '2s/^/    /; 3s/\\.sh/.sh:3/' CLAUDE.md",
	],
	"rule texts": [
		"mkdir -p docs/agents/rules; echo 'Text.' > docs/agents/rules/r-one.txt; echo 'rule_text r-one' >> scripts/a.sh",
		"mkdir -p docs/agents/rules; echo 'Text.' > docs/agents/rules/r-two.txt",
		"echo 'rule_text r-none' >> scripts/a.sh; echo 'readRuleText(\"r-gone\");' >> scripts/lib/two.js",
		"mkdir -p docs/agents/rules; echo 'Text.' > docs/agents/rules/r-3.txt; echo 'readRuleText(\"r-3\");' >> scripts/lib/three.js",
	],
	"the hooks and the anchors": [
		"echo '{' > self-plugin/hooks/hooks.json",
		"echo '{' > .claude/guard-registry-anchors.json",
		"rm .claude/guard-registry-anchors.json",
		"rm self-plugin/hooks/hooks.json",
		`sed -i 's/"command":"scripts/"if":"Bash(git *)","command":"scripts/' self-plugin/hooks/hooks.json`,
		"mkdir -p .claude; mv self-plugin/hooks/hooks.json .claude/settings.json",
	],
	"ignored and untracked documents": [
		"mkdir -p docs; cp CLAUDE.md docs/a.md; echo docs/a.md > .gitignore",
		"mkdir -p docs/b; cp CLAUDE.md docs/b/x.md; echo 'docs/*' > .gitignore; echo '!docs/b' >> .gitignore",
		"mkdir -p docs/c; sed 's/a.sh/none.sh/' CLAUDE.md > docs/c/é.md; echo 'c/' > docs/.gitignore",
		"mkdir -p docs; cp CLAUDE.md docs/d.md; git add -A; echo docs > .gitignore",
	],
	"files that cannot be read": [
		"chmod 000 scripts/lib/two.js",
		"chmod 000 scripts/a.sh",
		"chmod 000 CLAUDE.md",
		"echo x > scripts/lib/z.js; chmod 000 scripts/lib/z.js",
		"mkdir -p docs/a; cp CLAUDE.md docs/a/x.md; chmod 000 docs/a",
		"chmod 000 scripts/lib/one.sh .claude/guard-registry-anchors.json",
	],
	"no repository, or a damaged one": [
		"rm -rf .git",
		"echo junk > .git/index",
		"echo junk > .git/HEAD",
		"head -c 40 .git/index > .git/x; cp .git/x .git/index",
		"rm scripts/check-guard-registry.js",
		"rm .git/index",
	],
	"commits compared": [
		{
			do: "echo '# more' >> scripts/lib/one.sh; git add -A; git commit -qm z",
			args: ["--touched-by HEAD", "--against HEAD~1"],
		},
		{
			do: "echo '// more' >> scripts/lib/three.js; git add -A; git commit -qm z; sed -i s/Keep/Hold/ CLAUDE.md",
			args: ["--touched-by HEAD", "--against HEAD"],
		},
		{
			do: "sed -i 's/three/four/' scripts/lib/two.js; echo 4 > scripts/lib/four.js; git add -A; git commit -qm z",
			args: ["--touched-by HEAD", "--against HEAD~1 --head HEAD"],
		},
		{
			do: "git mv scripts/a.sh scripts/z.sh; sed -i 's/a.sh/z.sh/' CLAUDE.md; git commit -qam z",
			args: ["--touched-by HEAD", "--against HEAD~1"],
		},
	],
	"anchors written": [
		{
			do: "echo '# more' >> scripts/lib/one.sh",
			args: ["--review scripts/a.sh"],
		},
		{ do: "echo '// more' >> scripts/lib/three.js", args: ["--review"] },
		{
			do: `${write("scripts/c.js", 'require("./lib/three.js"); require("./lib/two.js");')}; ${rules("scripts/c.js")}`,
			args: ["--review", "--review scripts/c.js"],
		},
		{ do: "rm scripts/lib/three.js scripts/a.sh", args: ["--review"] },
	],
};

const sameSize = (file, from, to) =>
	`touch -r ${file} .git/when; sed -i 's/${from}/${to}/' ${file}; touch -r .git/when ${file}`;

export const TURNS = {
	"a repository that changes between runs": [
		[
			"true",
			sameSize("scripts/lib/one.sh", "one", "two"),
			sameSize("scripts/lib/three.js", "3", "4"),
			"git checkout -q scripts",
			"mkdir docs; mv CLAUDE.md docs/x.md",
		],
		[
			"true",
			sameSize("scripts/lib/three.js", "3", "5"),
			"node $C --review > /dev/null 2>&1; git add -A; git commit -qm z",
			sameSize("scripts/a.sh", "one", "two"),
			"git checkout -q HEAD~1 -- scripts/lib",
		],
		[
			"true",
			"echo 'require(\"./lib/three.js\");' >> scripts/b.js",
			sameSize("scripts/lib/two.js", "three", "seven"),
			"cp scripts/lib/three.js scripts/lib/seven.js",
			sameSize("scripts/lib/seven.js", "3", "7"),
			sameSize("CLAUDE.md", "Stay", "Halt"),
		],
		[
			"true",
			"echo CLAUDE.md > .gitignore",
			sameSize("scripts/lib/one.sh", "one", "six"),
			"rm scripts/lib/two.js",
			"git checkout -q .",
		],
		[
			"true",
			sameSize(".claude/guard-registry-anchors.json", '": "...', '": "abc'),
			sameSize("scripts/b.js", "two", "six"),
			"git add -A; git commit -qm z; git checkout -q HEAD~1",
			sameSize("scripts/lib/one.sh", ":", "1"),
		],
	],
};

const SHELL = [
	'. "$0/../lib/L.sh"',
	"source $x/lib/L.sh",
	"source",
	".",
	"",
	"  ",
	'  "$0/../lib/L.sh"',
	"echo lib/L.sh",
	"# . lib/L.sh",
	'node "$here/lib/L.js"',
	'p="$here/lib/L.js"',
	'node "$p"',
	"x; . lib/L.sh; source",
	"rule_text r-L",
	"\\",
	'if [ "$x" = source ]; then',
];
const SCRIPT_LINES = [
	'require("./lib/L.js");',
	'require("./L.js");',
	"const { a } = require('./lib/L.js'), b = 1;",
	'// require("./lib/L.js");',
	'x("//"); require("./lib/L.js");',
	'require("./L.js"); require("./M.js");',
	"/* source",
	"",
	"lib/L.sh */",
	'import "./lib/L.js";',
	'require( "./lib/L.js" );',
	'require("../gM.js");',
	'run("node", `$' + "{here}/lib/L.js`);",
	'readRuleText("r-L");',
	"const s = 1; // source",
];
const quoted = (s) => `'${s.replaceAll("'", String.raw`'\''`)}'`;

export const GROWN = {
	seed: 510_400,
	jobs: 40, // guess, #8587
	args: ["", "--json"],
	grow(roll) {
		const numbers = Array.from({ length: 12 }, (_, i) => i + 1);
		const files = numbers.flatMap((g) => [
			`scripts/g${g}.${g % 2 ? "sh" : "js"}`,
			`scripts/lib/l${g}.sh`,
			`scripts/lib/l${g}.js`,
		]);
		return [
			...files.filter((f) => !f.includes("/lib/")).map((f) => rules(f)),
			...files.flatMap((f) => {
				const pool = f.endsWith(".sh") ? SHELL : SCRIPT_LINES;
				return Array.from({ length: 1 + roll(5) }, () => {
					const line = pool[roll(pool.length)]
						.replaceAll("L", `l${1 + roll(12)}`)
						.replaceAll("M", `${1 + roll(12)}`);
					return `echo ${quoted(line)} >> ${f}`;
				});
			}),
		];
	},
};

export const DAMAGE = {
	small: {
		seed: 5_148_300,
		jobs: 24, // guess, #8587
		turns: 4,
		faults: 3,
		files: [/./],
		args: ["", "--json", "", "--review"],
	},
	real: {
		seed: 9_021_700,
		jobs: 2, // guess, #8587
		turns: 2,
		faults: 500, // guess, #8587
		files: [
			/^docs\/.*\.(?:md|txt)$/,
			/^CLAUDE\.md$/,
			/^\.claude\/.*\.(?:md|json)$/,
			/^self-plugin\/.*\.json$/,
			/^scripts\/[^/]*\.(?:js|sh|mts)$/,
			/^scripts\/lib\//,
		],
		args: ["", "--json"],
	},
};

export const REAL_EDITS = {
	clean: ["true", { do: "true", args: ["--json"] }],
	"the checker over its own repository": [
		{ base: "own", do: "true" },
		{ base: "own", do: "true" },
	],
};

export const OPTIONS = [
	"",
	"--json",
	"--warn",
	"--roster",
	"--roster --json",
	"--root .",
	"--root nowhere",
	"--root",
	"--against HEAD",
	"--against HEAD~1",
	"--against HEAD~1 --head HEAD",
	"--against nothing",
	"--json --against HEAD~1",
	"--touched-by HEAD",
	"--touched-by nothing",
	"--review",
	"--review scripts/a.sh",
	"--review scripts/none.sh",
	"--review --root .",
	"--sole-writer",
	"--taking",
	"--unknown",
];

export const OPTIONS_ON = [
	"echo '# more' >> scripts/lib/one.sh; git add -A; git commit -qm z",
	`echo '// more' >> scripts/lib/three.js; sed -i s/b.js/c.js/ CLAUDE.md; git add -A; git commit -qm z`,
	`echo 'node "$here/b.js"' >> scripts/a.sh; sed -i s/Stay/Halt/ CLAUDE.md; git add -A; git commit -qm z`,
];

export const READS = {
	"a guard": [
		"echo '# more' >> scripts/a.sh",
		"echo '// more' >> scripts/b.js",
	],
	"a library": [
		"echo '# more' >> scripts/lib/one.sh",
		"echo '// more' >> scripts/lib/two.js",
	],
	"a library's library": [
		"echo '// more' >> scripts/lib/three.js",
		`echo '. "$0/../two.sh"' > scripts/lib/one.sh; echo two > scripts/lib/two.sh`,
	],
	"a document": [
		"sed -i 's/a.sh/none.sh/' CLAUDE.md",
		"mkdir docs; sed 's/a.sh/none.sh/' CLAUDE.md > docs/x.md",
	],
	"a document in .claude": [
		"sed 's/a.sh/none.sh/' CLAUDE.md > .claude/x.md",
		"mkdir .claude/y; sed 's/b.js/none.js/' CLAUDE.md > .claude/y/x.md",
	],
	"the anchors": [
		`sed -i 's/": ".../": "abc/' .claude/guard-registry-anchors.json`,
		"rm .claude/guard-registry-anchors.json",
	],
	"the hooks": [
		"echo '{}' > self-plugin/hooks/hooks.json",
		"sed -i 's/ scripts.b.js//' self-plugin/hooks/hooks.json",
	],
};

export const normalise = (s) =>
	s
		.replaceAll(" | --review --stale", "")
		.replaceAll(
			/documents listed by git, ignored ones left out; (?=\d+ path)/g,
			"",
		)
		.replaceAll(/(scandir '[^'\n]*)\/'/g, "$1'")
		.replaceAll(/\d+ (?=path\(s\) dropped as ignored)/g, "")
		.replaceAll(
			/--review <guard-path>,(?:\n|\\n) {2}or every one at once with --review --stale\./g,
			"--review <guard-path>.",
		)
		.replaceAll(
			/(FAILED OPEN — )(?:git exited 128|spawnSync git EPIPE)/g,
			"$1git ended",
		);
