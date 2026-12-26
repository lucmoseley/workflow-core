export const SCRIPT = "scripts/check-instruction-surface.js";

export const SMALL = String.raw`
git init -qb main; mkdir -p scripts/lib self-plugin/hooks .claude/skills/s docs/agents/rules
echo '# Rules' > CLAUDE.md
printf -- '---\nname: s\ndescription: Does s.\n---\n' > .claude/skills/s/SKILL.md
for r in r-one r-two; do echo "The text of $r." > docs/agents/rules/$r.txt; done
printf '#!/bin/sh\nrule_text r-one\n' > scripts/a.sh
echo 'const { t } = require("./two.js"); exports.decide = () => t("Stop.");' > scripts/lib/one.js
echo 'exports.t = (s) => s + require("./three.js").n;' > scripts/lib/two.js
echo 'exports.n = readRuleText("r-two");' > scripts/lib/three.js
echo '{"hooks":{"PreToolUse":[{"matcher":"Bash","hooks":[{"command":"scripts/a.sh"}]}]}}' > .claude/settings.json
echo '{"hooks":{"Stop":[{"hooks":[{"command":"node scripts/b.js"}]}]}}' > self-plugin/hooks/hooks.json
echo 'require("./lib/one.js").decide();' > scripts/b.js
echo '{"Stop":[{"name":"b","core":"one.js","tools":"Bash","failure":"open","tree":"host"}]}' > scripts/lib/guard-cores.json
G='{"digest":"","verdict":"at need","selfSufficient":"yes"}'
echo '{"measuredAt":{"date":"2026-01-01"},"poolFiles":{"CLAUDE.md":1},"poolRules":{"total":1},"hooks":{},"hookCommands":{},"skills":{},"guards":{"scripts/a.sh":'$G',"scripts/lib/one.js":'$G'}}' > scripts/instruction-surface-anchors.json
git add -A; git commit -qm x; node $C --rebaseline --no-claim; git commit -qam y
`;

export const SMALL_ARGS = ["", "--json"];

const COMMIT = "git add -A; git commit -qm z";
const kept = (s) => `${s}; ${COMMIT}`;
const object = (name) =>
	`o=$(git rev-parse ${name}); f=.git/objects/\${o:0:2}/\${o:2}`;
const gone = (name, args) => ({ do: `${object(name)}; rm -f $f`, args });
const cut = (name, bytes) =>
	`${object(name)}; head -c ${bytes} $f > .git/cut; chmod u+w $f; cp .git/cut $f`;
const measured = (...guards) =>
	`node -e 'const f="./scripts/instruction-surface-anchors.json",b=require(f);for(const g of ${JSON.stringify(guards)})b.guards[g]={digest:"0",verdict:"at need",selfSufficient:"yes"};fs.writeFileSync(f,JSON.stringify(b))'`;

const listing = (n, length) =>
	`o=$(git rev-parse HEAD:CLAUDE.md); { git ls-files -s; node -e 'for(let i=0;i<${n};i++)console.log("100644 '$o' 0\\tdata/"+String(i).padStart(${length - 5},"x"))'; } | git update-index --index-info; git commit -qm z`;

const ALL = ["", "--json", "--touched-by HEAD", "--rebaseline --no-claim"];

export const EDITS = {
	"a lost git object": [
		gone("HEAD:CLAUDE.md"),
		gone("HEAD:scripts/a.sh"),
		gone("HEAD:scripts/lib/two.js"),
		gone("HEAD:docs/agents/rules/r-two.txt"),
		gone("HEAD:scripts/lib/three.js"),
		gone("HEAD:docs/agents/rules/r-one.txt"),
		gone("HEAD:.claude/settings.json"),
		gone("HEAD:.claude/skills/s/SKILL.md"),
		gone("HEAD:scripts/lib/one.js"),
		gone("HEAD:scripts/lib/guard-cores.json"),
		gone("HEAD:self-plugin/hooks/hooks.json"),
		gone("HEAD:scripts/instruction-surface-anchors.json"),
	],
	"a lost git tree or commit": [
		gone("HEAD:scripts"),
		gone("HEAD:.claude"),
		gone("HEAD"),
		gone("HEAD~1:scripts", ["--touched-by HEAD"]),
		gone("HEAD^{tree}"),
	],
	"a damaged git object": [
		cut("HEAD:scripts/a.sh", 20),
		cut("HEAD:CLAUDE.md", 0),
		cut("HEAD:scripts/lib/two.js", 30),
		cut("HEAD:scripts/lib/two.js", 0),
		cut("HEAD:docs/agents/rules/r-one.txt", 12),
		cut("HEAD:scripts/lib/three.js", -4),
	],
	"a lost object, with other options": [
		gone("HEAD:scripts/lib/two.js", ["--touched-by HEAD~1"]),
		gone("HEAD:scripts/a.sh", ["--rebaseline --no-claim"]),
		gone("HEAD:scripts/lib/two.js", ["--rebaseline --no-claim"]),
		gone("HEAD:docs/agents/rules/r-two.txt", ["--rebaseline --no-claim"]),
		gone("HEAD:docs/agents/rules/r-one.txt", ["--touched-by HEAD~1"]),
	],
	"a git listing about 8 MiB long": [
		{ do: listing(32_600, 200), args: [""] },
		{ do: listing(38_900, 158), args: [""] },
		{ do: listing(45_000, 200), args: [""] },
		{ do: listing(45_000, 180), args: [""] },
	],
	"big files that are not committed": [
		{
			do: `for i in 1 2 3; do { echo "// $i"; yes "// a long line of notes to fill the file $i" | head -c 3000000; echo; } > scripts/lib/big$i.js; echo "require('./big$i.js');" >> scripts/lib/one.js; done; git add -A`,
			args: ["--touched-by HEAD", ""],
		},
		{
			do: `for i in 1 2; do { cat docs/agents/rules/r-one.txt; yes "more words $i" | head -c 4500000; } > docs/agents/rules/r-$i.txt; echo "rule_text r-$i" >> scripts/a.sh; done; git add -A`,
			args: ["--rebaseline --no-claim", "--touched-by HEAD", ""],
		},
		{
			do: `for i in 1 2 3 4; do { echo "// $i"; yes "// filler $i" | head -c 2500000; echo; } > scripts/lib/big$i.js; echo "require('./big$i.js');" >> scripts/lib/one.js; done; ${COMMIT}`,
			args: ["", "--touched-by HEAD~1"],
		},
	],
	"two guards with one text and two endings": [
		kept(
			`echo 'exports.a = 1;  # two' > scripts/b.js; cp scripts/b.js scripts/b.sh; ${measured("scripts/b.js", "scripts/b.sh")}`,
		),
		kept(
			`printf 'a  =  1   // x\nrule_text r-one\n' > scripts/c.sh; cp scripts/c.sh scripts/c.js; ${measured("scripts/c.sh", "scripts/c.js")}`,
		),
		kept(
			`printf 'let a   = 1; // note\n' > scripts/d.js; cp scripts/d.js scripts/d.sh; cp scripts/d.js scripts/d.txt; ${measured("scripts/d.txt", "scripts/d.sh", "scripts/d.js")}`,
		),
	],
	"files of one name in two folders": [
		kept(
			`mkdir -p tools/lib; cp scripts/lib/one.js tools/lib/one.js; echo 'exports.t = 5;' > tools/lib/two.js; ${measured("tools/lib/one.js")}`,
		),
		kept(
			`mkdir -p more; echo '#!/bin/sh\nrule_text r-two' > more/a.sh; ${measured("more/a.sh")}`,
		),
		kept(
			`mkdir -p tools/lib; cp scripts/lib/*.js tools/lib/; echo 'exports.n = readRuleText("r-one");' > tools/lib/three.js; ${measured("tools/lib/one.js")}`,
		),
	],
	"a deeper library prints another rule": [
		kept(`echo 'exports.n = readRuleText("r-one");' > scripts/lib/three.js`),
		kept(
			`echo 'exports.n = require("./four.js");' > scripts/lib/three.js; echo 'readRuleText("r-one"); readRuleText("r-two");' > scripts/lib/four.js`,
		),
		kept(
			`echo 'exports.n = require("./one.js"); readRuleText("r-one");' > scripts/lib/three.js`,
		),
	],
	"a change that is not committed": [
		`echo more >> CLAUDE.md; echo 'exports.t = 1;' > scripts/lib/two.js`,
		"echo more >> docs/agents/rules/r-one.txt; git add -A",
		`rm scripts/a.sh; echo '{}' > .claude/settings.json`,
		"mkdir .claude/skills/u; cp .claude/skills/s/SKILL.md .claude/skills/u/",
		`printf '\nbad (\n' >> scripts/lib/one.js; git add -A`,
	],
	"a broken file": [
		kept(`echo '{"hooks":' > .claude/settings.json`),
		kept("echo '{}' > scripts/instruction-surface-anchors.json"),
		kept("printf 'if (\\n' >> scripts/a.sh"),
		kept("printf 'const { = ;\\n' >> scripts/lib/two.js"),
		kept(`echo 'exports.x = (ids) => injectRules(ids);' >> scripts/lib/one.js`),
	],
	"no repository, or an odd one": [
		"rm -rf .git",
		"rm -rf .git; git init -q",
		"echo junk > .git/HEAD",
		"git checkout -q --detach HEAD~1",
		"git gc -q",
	],
	"files that cannot be read": [
		"chmod 000 scripts/instruction-surface-anchors.json",
		"chmod 000 .claude/settings.json CLAUDE.md",
		"rm -rf .git; chmod 000 scripts/a.sh",
		"rm -rf .git; chmod 000 scripts/lib/two.js",
	],
	"skills moved about": [
		kept(
			"mkdir .claude/skills/t; cp .claude/skills/s/SKILL.md .claude/skills/t/",
		),
		kept("rm -r .claude/skills/s"),
		kept(
			"mkdir -p .agents/skills/v; cp .claude/skills/s/SKILL.md .agents/skills/v/; ln -s ../../.agents/skills/v .claude/skills/v",
		),
		kept(
			`echo '{"skillOverrides":{"s":"off"},"hooks":{}}' > .claude/settings.json`,
		),
	],
};

const LIB_SAME_SIZE = (n) =>
	`touch -r scripts/lib/two.js .git/when; echo 'exports.t = (s) => s + require("./three.js").${n};' > scripts/lib/two.js; touch -r .git/when scripts/lib/two.js`;

export const TURNS = {
	"a repository that changes between runs": [
		[
			"true",
			kept(LIB_SAME_SIZE("m")),
			kept("echo 'The text of r-ten.' > docs/agents/rules/r-two.txt"),
			"git reset -q --hard HEAD~2",
		],
		[
			"true",
			kept("sed -i s/r-one/r-two/ scripts/a.sh"),
			kept(
				"sed -i s/Rules/Roles/ CLAUDE.md; echo many more words here >> CLAUDE.md",
			),
			"git reset -q --hard HEAD~1",
			"rm -r .claude/skills/s; echo '# Rules, a long list of them' > CLAUDE.md",
		],
		[
			"true",
			kept(LIB_SAME_SIZE("k")),
			kept("rm scripts/lib/three.js"),
			"git checkout -q HEAD~1",
			"sed -i 's/at need/always/' scripts/instruction-surface-anchors.json",
		],
		[
			"true",
			kept("sed -i s/PreToolUse/PostToolUse/ .claude/settings.json"),
			kept(LIB_SAME_SIZE("j")),
			gone("HEAD:scripts/lib/two.js").do,
		],
		[
			"true",
			'touch -r scripts/instruction-surface-anchors.json .git/when; sed -i \'s/"digest": "[0-9a-f]\\{4\\}/"digest": "beef/\' scripts/instruction-surface-anchors.json; touch -r .git/when scripts/instruction-surface-anchors.json',
			"git checkout -q scripts",
			gone("HEAD:scripts/a.sh").do,
		],
	],
};

export const DAMAGE = {
	small: {
		seed: 6_441_100,
		jobs: 24, // guess, #8587
		turns: 4,
		faults: 3,
		files: [/./],
		args: ["", "--json", "--threshold 1", "", "--rebaseline --no-claim"],
	},
	real: {
		seed: 2_095_300,
		jobs: 4, // guess, #8587
		turns: 2,
		faults: 260, // guess, #8587
		files: [
			/^docs\/.*\.(?:md|txt)$/,
			/^CLAUDE\.md$/,
			/^\.claude\/.*\.(?:md|json)$/,
			/^self-plugin\/.*\.(?:json|js|sh)$/,
			/^scripts\/[^/]*\.(?:js|sh|mts)$/,
			/^scripts\/lib\/.*\.(?:js|sh|mts)$/,
		],
		args: ["", "--json", "--threshold 1"],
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
	...ALL,
	"--warn",
	"--root .",
	"--root nowhere",
	"--threshold 1",
	"--threshold x",
	"--baseline scripts/instruction-surface-anchors.json",
	"--baseline CLAUDE.md",
	"--touched-by HEAD~1",
	"--touched-by HEAD --json",
	"--touched-by nothing",
	"--rebaseline --no-claim --at HEAD~1",
	"--rebaseline --no-claim --only scripts/a.sh",
	"--rebaseline --only skills",
	"--rebaseline --only unknown",
	"--reanchor-replayed",
	"--against HEAD",
	"--unknown",
];

export const OPTIONS_ON = [
	kept(LIB_SAME_SIZE("m")),
	kept("echo more >> docs/agents/rules/r-one.txt; echo more >> CLAUDE.md"),
	kept(
		`echo 'exports.n = readRuleText("r-one");' > scripts/lib/three.js; echo more >> CLAUDE.md`,
	),
];

export const READS = {
	"a guard": [
		kept("echo 'rule_text r-two' >> scripts/a.sh"),
		kept("echo 'exports.x = 2;' >> scripts/lib/one.js"),
	],
	"a library a guard is made of": [
		kept("echo 'exports.x = 2;' >> scripts/lib/two.js"),
		kept(LIB_SAME_SIZE("w")),
	],
	"a library's library": [
		kept("echo 'readRuleText(\"r-one\");' >> scripts/lib/three.js"),
		kept("echo 'exports.n = 2;' > scripts/lib/three.js"),
	],
	"a rule file": [
		kept("echo more >> docs/agents/rules/r-two.txt"),
		kept("echo more >> docs/agents/rules/r-one.txt"),
	],
	"the always-loaded file": [
		{
			do: kept("echo 'Many more words to read.' >> CLAUDE.md"),
			args: ["--json"],
		},
		{ do: kept("echo '# One' > CLAUDE.md"), args: ["--json"] },
	],
	"the hook settings": [
		kept("sed -i s/PreToolUse/Stop/ .claude/settings.json"),
		kept("sed -i 's/a.sh/a.sh --x/' .claude/settings.json"),
	],
	"the plugin's hooks": [
		kept("sed -i s/Stop/PreToolUse/ self-plugin/hooks/hooks.json"),
		kept("sed -i 's/b.js/b.js --x/' self-plugin/hooks/hooks.json"),
	],
	"the list of guard cores": [
		kept(
			`sed -i 's/"host"}/"host","host":"three.js"}/' scripts/lib/guard-cores.json`,
		),
		kept(
			`sed -i 's/"tree":"host"/"host":"guard-cores.json"/' scripts/lib/guard-cores.json`,
		),
	],
	"a skill": [
		kept(
			"mkdir .claude/skills/t; cp .claude/skills/s/SKILL.md .claude/skills/t/",
		),
		kept("rm -r .claude/skills/s"),
	],
	"the census": [
		'sed -i \'s/"digest": "..../"digest": "beef/\' scripts/instruction-surface-anchors.json',
		"sed -i 's/2026-01-01/2026-01-02/' scripts/instruction-surface-anchors.json",
	],
};

export const normalise = (s) =>
	s
		.replaceAll(
			/(unhandled error in [\w-]+: Error: Command failed: git )[^\n"\\]*/g,
			"$1<its arguments>",
		)
		.replaceAll(
			/(git cat-file --batch of )[^\n`"]*?(?= answered)/g,
			"$1<files>",
		);
