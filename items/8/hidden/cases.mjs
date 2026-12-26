export const SCRIPT = "scripts/check-context-budget.js";

export const SMALL = String.raw`
git init -qb main; mkdir -p scripts/lib self-plugin/hooks docs/agents/rules .claude/skills/s
echo '# Rules' > CLAUDE.md
printf -- '---\nname: s\ndescription: Does s.\n---\n' > .claude/skills/s/SKILL.md
for r in r-one r-two; do echo "The text of $r." > docs/agents/rules/$r.txt; done
echo 'const { t } = require("./lib/one.js");
const pick = () => readRuleText("r-one");
if (!ctx.told("r-one")) t({ latchAfter: "r-one", text: pick() });' > scripts/a.js
echo 'const u = require("./two.js"); exports.t = (o) => u.say(o.text);' > scripts/lib/one.js
echo 'exports.say = (s) => console.log(s);' > scripts/lib/two.js
printf '. "$%s/lib/three.sh"\nrule_text r-two\n' '{0%/*}' > scripts/b.sh
echo 'three() { :; }' > scripts/lib/three.sh
cp "$(dirname "$C")/lib/tracker-inject-text.js" scripts/lib/
echo '{"hooks":{"PreToolUse":[{"matcher":"Bash","hooks":[{"command":"node scripts/a.js"},{"command":"scripts/b.sh"}]}]}}' > self-plugin/hooks/hooks.json
git add -A; git commit -qm x
`;

export const SMALL_ARGS = ["", "--json"];

const quoted = (s) => `'${s.replaceAll("'", String.raw`'\''`)}'`;
const guard = (text) => `printf '%s\n' ${text} >> scripts/a.js`;
const hooks = (...more) =>
	`echo '${JSON.stringify({
		hooks: {
			PreToolUse: [
				{
					matcher: "Bash",
					hooks: ["node scripts/a.js", "scripts/b.sh", ...more].map(
						(command) => ({ command }),
					),
				},
			],
		},
	})}' > self-plugin/hooks/hooks.json`;

const after = (guardLine, one, two) =>
	[
		guardLine && `echo ${quoted(guardLine)} >> scripts/a.js`,
		one && `echo ${quoted(one)} >> scripts/lib/one.js`,
		two && `echo ${quoted(two)} >> scripts/lib/two.js`,
	]
		.filter(Boolean)
		.join("; ");
const saysAlso = (field) =>
	`sed -i ${quoted(`3s/t({ /t({ ${field}, /`)} scripts/a.js`;

const MOVED =
	"sed -n 2,3p scripts/a.js > .git/x; sed -i 2,3d scripts/a.js; cat .git/x >> scripts/lib/two.js";

export const EDITS = {
	"text like code in a string, and a tag split over two files": [
		`${saysAlso('b: "{ <b>"')}; ${after("});", "return pick();", 'const s = "</b>";')}`,
		`${saysAlso("b: '{ <i>'")}; ${after("});\nsay(pick());", "</i>", "")}`,
		`${saysAlso("b: '{ <em>'")}; ${after("});", "x = { y: pick() };", "`</em>`")}`,
		`${saysAlso("b: `{ <p>`")}; ${after("});", "return { text: pick() };", "</p>;")}`,
		`${saysAlso('b: "{ <b>"')}; ${after("});", "x = pick();", "// </b>")}`,
		after("const v = <b>;", 'const s = "{ </b> pick()";', ""),
	],
	"a library with a bracket left open": [
		`echo 'const c = (x) => {' >> scripts/lib/one.js; (echo 'const k = 1;'; sed -n 2p scripts/a.js; echo 'return pick();'; sed -n 3p scripts/a.js) >> scripts/lib/two.js; sed -i 2,3d scripts/a.js`,
		`(echo 'const c = (x) => {'; sed -n 2p scripts/a.js; echo 'return pick();'; sed -n 3p scripts/a.js) >> scripts/lib/one.js; sed -i 2,3d scripts/a.js`,
		`sed -n 2p scripts/a.js > .git/x; echo 'return pick();' >> .git/x; sed -n 3p scripts/a.js >> .git/x; sed -i 2,3d scripts/a.js; echo 'const c = (x) => {' >> scripts/a.js; cat .git/x >> scripts/lib/one.js`,
		after("", "", "f(("),
		`echo 'const d = { e: [' >> scripts/lib/one.js; ${MOVED}`,
		after("", "}", "x = `${"),
	],
	"a rule fetched in one file and printed in another": [
		`sed -i 2d scripts/a.js; sed -i 's/t }/t, pick }/' scripts/a.js; echo 'exports.pick = () => readRuleText("r-one");' >> scripts/lib/one.js`,
		`echo 'exports.say = (s) => console.log(s, readRuleText("r-two"));' > scripts/lib/two.js`,
		`echo 'const b = readRuleText("r-one"); exports.b = b;' >> scripts/lib/two.js`,
		`${guard(`'const a2 = pick; t({ text: a2(), latchAfter: "r-one" });'`)}`,
		`${guard('\'injectRules(["r-two", "r-one"]);\'')}`,
	],
	"comments and strings around a rule": [
		`sed -i '2s|^|// |' scripts/a.js; ${guard(`'const s = "readRuleText(\\"r-one\\")";'`)}`,
		`sed -i '2s|readRuleText|/* x */ readRuleText|' scripts/a.js; echo '/* open' >> scripts/lib/one.js`,
		`${guard("'/* say(pick());' 'say(pick()); */ say(pick());'")}`,
		`${guard("'const re = /[/*]\"/; say(pick()); // \"'")}`,
		"sed -i 's/^rule_text/# rule_text r-one\\nrule_text/' scripts/b.sh",
	],
	"many libraries": [
		`for i in $(seq 60); do echo "require('./n$((i+1)).js');" > scripts/lib/n$i.js; done; echo 'say(readRuleText("r-two"));' > scripts/lib/n61.js; echo 'require("./n1.js");' >> scripts/lib/two.js`,
		`for i in $(seq 90); do echo "exports.x = $i;" > scripts/lib/m$i.js; echo "require('./m$i.js');" >> scripts/lib/one.js; done; echo 'readRuleText("r-two");' >> scripts/lib/m90.js`,
		`for i in $(seq 70); do echo ". \\"\${0%/*}/lib/k$((i+1)).sh\\"" > scripts/lib/k$i.sh; done; echo 'rule_text r-one' > scripts/lib/k71.sh; echo '. "\${0%/*}/lib/k1.sh"' >> scripts/b.sh`,
	],
	"files of one name in two folders": [
		`mkdir -p tools/lib; cp scripts/a.js tools/a.js; echo 'exports.t = () => say(readRuleText("r-two"));' > tools/lib/one.js; ${hooks("node tools/a.js")}`,
		`mkdir -p scripts/lib/x; echo 'say(readRuleText("r-two"));' > scripts/lib/x/two.js; echo 'require("./x/two.js");' >> scripts/lib/one.js`,
		`mkdir -p tools/lib; cp scripts/b.sh tools/b.sh; echo 'rule_text r-one' > tools/lib/three.sh; ${hooks("tools/b.sh")}`,
	],
	"libraries that load each other, or are not there": [
		`echo 'require("./one.js"); say(readRuleText("r-two"));' >> scripts/lib/two.js`,
		"rm scripts/lib/two.js",
		"rm scripts/a.js",
		`echo 'require("../a.js");' >> scripts/lib/one.js`,
		"rm scripts/lib/three.sh; mkdir scripts/lib/three.sh",
	],
	"rule texts": [
		"rm docs/agents/rules/r-one.txt",
		"yes 'A long rule text.' | head -300 > docs/agents/rules/r-two.txt",
		"yes 'A long rule text, again.' | head -200 > docs/agents/rules/r-one.txt",
		"rm -r docs/agents/rules",
		"printf 'é ü ñ\\r\\n\\r\\n' > docs/agents/rules/r-two.txt",
	],
	"the always-loaded files": [
		"yes 'Many words to read.' | head -1500 > CLAUDE.md",
		"echo '@docs/more.md' >> CLAUDE.md; echo 'More.' > docs/more.md; echo '@CLAUDE.md' >> docs/more.md",
		`for i in 1 2 3; do mkdir .claude/skills/s$i; printf -- '---\nname: s%s\ndescription: >\n  Does %s\n  and more.\n---\n' $i $i > .claude/skills/s$i/SKILL.md; done`,
		"mkdir .claude/agents; printf -- '---\\nname: g\\ndescription: An agent.\\n---\\nText.\\n' > .claude/agents/g.md",
		"rm CLAUDE.md; echo '# Agents' > AGENTS.md",
	],
	"the hooks": [
		"echo '{' > self-plugin/hooks/hooks.json",
		`sed -i 's/PreToolUse/PostToolUse/; s/"Bash"/"Edit|Write"/' self-plugin/hooks/hooks.json`,
		"rm self-plugin/hooks/hooks.json",
		`mkdir -p .claude; sed 's/Bash/Read/' self-plugin/hooks/hooks.json > .claude/settings.json`,
		`sed -i 's/"Bash"/"*"/' self-plugin/hooks/hooks.json`,
	],
	"files that cannot be read": [
		"chmod 000 scripts/lib/two.js",
		"chmod 000 CLAUDE.md",
		"chmod 000 scripts/a.js",
		"chmod 000 docs/agents/rules/r-one.txt",
		"chmod 000 .claude/skills/s/SKILL.md",
	],
	"no repository, or a damaged one": [
		"rm -rf .git",
		"echo junk > .git/HEAD",
		"echo junk > .git/index",
		"rm -rf .git/objects/??",
	],
};

const sameSize = (word) =>
	`touch -r scripts/lib/two.js .git/when; echo 'exports.say = (s) => ${word}(s);' > scripts/lib/two.js; touch -r .git/when scripts/lib/two.js`;
const RULE_SAME_SIZE =
	"touch -r scripts/b.sh .git/when; sed -i s/r-two/r-one/ scripts/b.sh; touch -r .git/when scripts/b.sh";

export const TURNS = {
	"a repository that changes between runs": [
		[
			"true",
			RULE_SAME_SIZE,
			"echo 'say(readRuleText(\"r-two\"));' >> scripts/lib/two.js; git add -A; git commit -qm z",
			"git reset -q --hard HEAD~1",
			"echo more >> docs/agents/rules/r-one.txt",
		],
		[
			"true",
			`${sameSize("printing")}; sed -i 's/printing(s)/pick(); a(s)/' scripts/lib/two.js`,
			RULE_SAME_SIZE,
			"rm scripts/lib/one.js",
			"git checkout -q .",
		],
		[
			"true",
			"echo more words >> CLAUDE.md",
			"touch -r scripts/a.js .git/when; sed -i s/latchAfter/latchAfted/ scripts/a.js; touch -r .git/when scripts/a.js",
			"git stash -q",
			"sed -i s/PreToolUse/PostToolUse/ self-plugin/hooks/hooks.json",
		],
		[
			"true",
			"touch -r docs/agents/rules/r-two.txt .git/when; printf 'é text of r-two' > docs/agents/rules/r-two.txt; touch -r .git/when docs/agents/rules/r-two.txt",
			"touch -r scripts/a.js .git/when; sed -i 's/told(/tomb(/' scripts/a.js; touch -r .git/when scripts/a.js",
			"git checkout -q scripts/a.js; git add -A; git commit -qm z",
		],
		[
			"true",
			"sed -i 's/Does s/Done s/' .claude/skills/s/SKILL.md",
			RULE_SAME_SIZE,
			"echo 'say(pick());' >> scripts/lib/two.js",
			"mv scripts/lib/two.js scripts/lib/2.js; sed -i s/two/2/ scripts/lib/one.js",
		],
	],
};

const LATCHES = [
	'if (!ctx.told("R")) t({ latchAfter: "R", text: rule() });',
	'ctx.told("R") || t({ text: rule(), latchAfter: "R" });',
	`if (!ctx.told("R")) { t({ latchAfter: "R", text: \`x \${rule()}\` }); }`,
	'if (!ctx.told("R")) t({ latchAfter: "R", a: <b>, text: rule() });',
	'if (!ctx.told("R")) t({ a: "{ <b>", latchAfter: "R", text: rule() });',
	'const s = "x({ <b> "; if (!ctx.told("R")) t({ latchAfter: "R", text: rule() });',
];
const NOISE = [
	"const v = <b>;",
	"const v = <b> + 1;",
	"x = <b>",
	"</b>;",
	'const s = "</b>";',
	'const s = "<b>";',
	'const s = "{ <b> rule() }";',
	'const s = "</b> }";',
	'x = "{";',
	"x = (1, [2);",
	"}",
	"{",
	"if (x) {",
	"f(",
	"const c = (x) => {",
	"const c = (x) => { return rule();",
	"const d = [",
	`\`\${"{"}\`;`,
	'const re = /[{"]/;',
	"</i>;",
	"return <i>{rule()}",
	"</i> }",
	"const n = 1",
	"const k = rule",
	"function z() {",
	"say(rule());",
	'say(readRuleText("R"));',
	'let y = "rule() }";',
	'// <b> and { and "',
	"/* { <i> */",
	'injectRules(["R"]);',
	"return rule();",
	"return { text: rule() };",
	"const n = 1;",
	'const s = "const c = () => { return 1;";',
	"const s = 'function c() { ';",
	'const s = "x = (";',
	"const v = <b>{",
	"</b> }",
	"});",
	'const s = "{ latchAfter: ";',
	'const s = "const c = () => { return rule();";',
];

export const GROWN = {
	seed: 880_100,
	jobs: 30, // guess, #8587
	args: ["", "--json"],
	grow(roll) {
		const numbers = Array.from({ length: 16 }, (_, i) => i + 1);
		return [
			'for i in $(seq 16); do echo "Rule $i." > docs/agents/rules/r-$i.txt; echo "require(\'./lib/g$i-in.js\');" > scripts/g$i.js; echo "require(\'./g$i-deep.js\');" > scripts/lib/g$i-in.js; done',
			`${hooks("G")}; sed -i "s|{\\"command\\":\\"G\\"}|$(for i in $(seq 16); do printf '{"command":"node scripts/g%s.js"},' $i; done)|; s/,]/]/" self-plugin/hooks/hooks.json`,
			...numbers.flatMap((g) => {
				const files = [
					`scripts/g${g}.js`,
					`scripts/lib/g${g}-in.js`,
					`scripts/lib/g${g}-deep.js`,
				];
				const lines = [
					'const rule = () => readRuleText("R");',
					LATCHES[roll(LATCHES.length)],
				].map((l) => [l, roll(3) ? 0 : roll(3)]);
				for (let k = 1 + roll(5); k--; )
					lines.splice(roll(lines.length + 1), 0, [
						NOISE[roll(NOISE.length)],
						roll(3),
					]);
				return lines.map(
					([l, f]) =>
						`echo ${quoted(l.replaceAll('"R"', `"r-${g}"`))} >> ${files[f]}`,
				);
			}),
		];
	},
};

export const DAMAGE = {
	small: {
		seed: 7_712_000,
		jobs: 20, // guess, #8587
		turns: 4,
		faults: 3,
		files: [/./],
		args: ["", "--json"],
	},
	real: {
		seed: 3_100_600,
		jobs: 4, // guess, #8587
		turns: 2,
		faults: 160, // guess, #8587
		files: [
			/^docs\/.*\.(?:md|txt)$/,
			/^CLAUDE\.md$/,
			/^\.claude\/.*\.(?:md|json)$/,
			/^self-plugin\/.*\.(?:json|js|sh)$/,
			/^scripts\/[^/]*\.(?:js|sh|mts)$/,
			/^scripts\/lib\/.*\.(?:js|sh|mts)$/,
		],
		args: ["", "--json"],
	},
};

export const REAL_EDITS = {
	clean: [
		{ do: "true", args: ["", "--json"] },
		{ do: "true", args: ["", "--json"] },
	],
	"the checker over its own repository": [
		{ base: "own", do: "true" },
		{ base: "own", do: "true" },
	],
};

export const OPTIONS = [
	"",
	"--json",
	"--warn",
	"--root .",
	"--root nowhere",
	"--root",
	"--notify scripts/a.js",
	"--notify scripts/lib/two.js",
	"--notify CLAUDE.md",
	"--notify nothing",
	"--against HEAD",
	"--against HEAD~1",
	"--against nothing",
	"--json --against HEAD~1",
	"--unknown",
];

export const OPTIONS_ON = [
	"yes 'Many words to read.' | head -1500 > CLAUDE.md; git add -A; git commit -qm z",
	"yes 'A long rule text.' | head -300 > docs/agents/rules/r-one.txt; echo 'say(pick());' >> scripts/a.js; git add -A; git commit -qm z",
	"echo 'say(readRuleText(\"r-two\"));' >> scripts/lib/two.js; yes 'More to read.' | head -1900 > CLAUDE.md; git add -A; git commit -qm z",
];

export const READS = {
	"a guard": [
		`${guard(`'say(readRuleText("r-two"));'`)}`,
		"echo 'rule_text r-one' >> scripts/b.sh",
	],
	"a library": [
		`echo 'say(readRuleText("r-two"));' >> scripts/lib/one.js`,
		"echo 'rule_text r-one' >> scripts/lib/three.sh",
	],
	"a library's library": [
		`echo 'say(readRuleText("r-two"));' >> scripts/lib/two.js`,
		`echo 'require("./four.js");' >> scripts/lib/two.js; echo 'say(readRuleText("r-two"));' > scripts/lib/four.js`,
	],
	"a rule text": [
		"echo more >> docs/agents/rules/r-one.txt",
		"echo more >> docs/agents/rules/r-two.txt",
	],
	"the always-loaded file": [
		"echo more >> CLAUDE.md",
		"echo '# Agents' > AGENTS.md",
	],
	"a skill's description": [
		"sed -i 's/Does s/Does s and more/' .claude/skills/s/SKILL.md",
		"mkdir .claude/skills/t; cp .claude/skills/s/SKILL.md .claude/skills/t/",
	],
	"the hooks": [
		"sed -i s/Bash/Read/ self-plugin/hooks/hooks.json",
		"sed -i 's/PreToolUse/PostToolUse/' self-plugin/hooks/hooks.json",
	],
	"the tracker's text": [
		"sed -i 's/tracker/tracker and more/' scripts/lib/tracker-inject-text.js",
		"sed -i 's/issue/open issue/' scripts/lib/tracker-inject-text.js",
	],
};
