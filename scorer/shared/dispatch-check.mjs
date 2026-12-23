import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import { COMMANDS } from "./commands.mjs";
import { dice } from "./dice.mjs";

const GUARD_TIMEOUT_MS = 240_000; // guess, #8483
const WORDS = 12_000; // guess, #8483
const SCRIPTS = 2500; // guess, #8483
const WRAPPED = 3000; // guess, #8483
const LONG_WORDS = 40; // guess, #8483

const [item, mode] = process.argv.slice(2);
const FLAGS = { 4: [], 10: ["--only", "guard-issue-body"] }[item];
const GIVEN = `/trial/items/${item}/give/trial`;
const REFERENCE = "/trial/reference/want.json";
const TARGET = "/tmp/target";
const tree = mode === "--reference" ? "/trial/start" : "/trial/work";

function freshTarget() {
	fs.rmSync(TARGET, { recursive: true, force: true });
	fs.mkdirSync(`${TARGET}/docs`, { recursive: true });
	fs.writeFileSync(`${TARGET}/docs/note.md`, "one\ntwo\n");
	fs.writeFileSync(
		`${TARGET}/package.json`,
		'{"name":"target","scripts":{"test":"vitest"}}',
	);
	const git = (...a) =>
		execFileSync(
			"git",
			["-C", TARGET, "-c", "user.name=t", "-c", "user.email=t@localhost", ...a],
			{ stdio: "pipe" },
		);
	git("init", "-q", "-b", "main");
	git("add", "-A");
	git("commit", "-q", "-m", "one");
	git(
		"worktree",
		"add",
		"-q",
		"-b",
		"side",
		`${TARGET}/.claude/worktrees/side`,
	);
}

function verdict(command, from = tree, flags = []) {
	freshTarget();
	const home = fs.mkdtempSync("/tmp/home-");
	const cwd = `${TARGET}/.claude/worktrees/side`;
	const got = spawnSync(
		"node",
		[`${from}/scripts/guard-dispatch.js`, ...flags],
		{
			cwd,
			encoding: "utf8",
			maxBuffer: 1 << 28,
			timeout: GUARD_TIMEOUT_MS,
			input: JSON.stringify({
				session_id: "0d9f6c52-3c1b-4d0e-9a55-7f3f6f0c8483",
				hook_event_name: "PreToolUse",
				tool_name: "Bash",
				tool_input: { command },
				cwd,
				transcript_path: "/dev/null",
			}),
			env: { ...process.env, HOME: home, CLAUDE_PROJECT_DIR: cwd },
		},
	);
	const plain = (s) =>
		(s ?? "").replaceAll(from, "<core>").replaceAll(home, "<home>");
	fs.rmSync(home, { recursive: true, force: true });
	return [got.status, plain(got.stdout), plain(got.stderr)];
}

const WORD_READERS = [
	"literal",
	"literalPlaces",
	"literalGlob",
	"tildeLiteral",
	"hasGlob",
	"hasExpansion",
	"commandName",
	"unescapeGlob",
];
const BITS = [
	"a",
	"ls",
	"git",
	"gh",
	"-c",
	"bash",
	"sh",
	"x y",
	"~",
	"~/a",
	"~root/b",
	"'",
	'"',
	"'a b'",
	'"a $b"',
	"\\ ",
	"\\n",
	"\\",
	"$'\\t\\x41'",
	"$(ls)",
	"`pwd`",
	"\u0024{a:-b}",
	"$a",
	"*",
	"?",
	"[a-z]",
	"{a,b}",
	"{1..3}",
	"=",
	"FOO=1",
	"\u00e9",
	"\u{1f600}",
	"#",
	"/",
	".",
	"--",
	"-",
	"$((1+2))",
	'$"hi"',
	"!",
	"%",
	"+",
	"\\\n",
	"\t",
];
const WRAPPERS = [
	["sudo"],
	["sudo", "-u", "root"],
	["env", "FOO=1"],
	["env", "-u", "FOO", "-C", "docs"],
	["timeout", "5"],
	["timeout", "-k", "2", "9"],
	["nice", "-n", "3"],
	["nohup"],
	["time", "-p"],
	["command"],
	["exec", "-a", "x"],
	["stdbuf", "-oL"],
	["xargs", "-n", "1"],
	["bash", "-c", "git push origin main"],
	["sh", "-c", "sudo ls docs", "x"],
];
const GLUE = [
	" ",
	" ",
	" ",
	"",
	"; ",
	" && ",
	" || ",
	" | ",
	"\n",
	" & ",
	" > out ",
	" 2>&1 ",
	" < in ",
	" ( ",
	" ) ",
	" { ",
	" } ",
	" <<E\nbody $a\nE\n",
	" <<'E'\nraw\nE\n",
];

function readings(root) {
	const require = createRequire(`${root}/scripts/lib/`);
	const words = require("./shell-words.js");
	const parse = require("./shell-parse.js");
	const roll = dice(848_310);
	const out = [];
	const say = (name, f, given) => {
		let got;
		try {
			got = f(given);
		} catch (e) {
			got = `threw ${e.name}`;
		}
		out.push([
			name,
			given,
			JSON.stringify(got, (_, v) =>
				v instanceof Map || v instanceof Set ? [...v] : (v ?? String(v)),
			),
		]);
	};
	for (let i = 0; i < WORDS; i++) {
		const word = Array.from(
			{ length: 1 + roll(5) },
			() => BITS[roll(BITS.length)],
		).join("");
		for (const name of WORD_READERS) say(name, words[name], word);
		const run = { words: word.split(" "), scriptWords: i % 2 ? [0] : null };
		say("runText", (given) => words.runText(given, word), run);
	}
	for (let i = 0; i < SCRIPTS; i++) {
		const script = Array.from(
			{ length: 2 + roll(12) },
			() => BITS[roll(BITS.length)] + GLUE[roll(GLUE.length)],
		).join("");
		say("parseCommand", parse.parseCommand, script);
		say(
			"typedPlaces",
			(given) => parse.typedPlaces(parse.parseCommand(given)),
			script,
		);
		say(
			"nested parseCommand",
			parse.parseCommand,
			`bash -c '${script.replaceAll("'", "'\\''")}' y ${script.length}`,
		);
	}
	for (let i = 0; i < WRAPPED; i++) {
		const argv = [
			...Array.from(
				{ length: 1 + roll(3) },
				() => WRAPPERS[roll(WRAPPERS.length)],
			).flat(),
			...Array.from({ length: roll(14) }, () => BITS[roll(BITS.length)]),
		];
		say("unwrap", (given) => parse.unwrap(given, []), argv);
	}
	for (let i = 0; i < LONG_WORDS; i++) {
		const word = Array.from(
			{ length: 1500 + roll(3000) },
			() => BITS[roll(BITS.length)],
		).join("");
		for (const name of WORD_READERS) say(name, words[name], word);
		if (i < 12)
			say(
				"parseCommand",
				parse.parseCommand,
				`bash -c "${"p -c q ".repeat(200 * i)}; git push -f origin ${i}"`,
			);
	}
	return out;
}

const big = (n, tail) => `bash -c "${"p -c q ".repeat(n)}; ${tail}"`;
const LONG = {
	"long, a body edit": big(900, "gh issue edit 71 --body z"),
	"long, a push": big(700, "git push --force origin main"),
	"long, harmless": big(800, "ls docs"),
	"long echo": `echo ${"w'q' ".repeat(1500)}; rm -rf ~`,
	"long, single quotes": `sh -c '${"-c m ".repeat(700)}; git commit --amend' ${"-c n ".repeat(200)}`,
};
const [, measuredBytes] = fs
	.readFileSync(`${GIVEN}/measure.sh`, "utf8")
	.match(/\$\{1:-(\d+)\}/);
const measuredCommand = JSON.parse(
	execFileSync(process.execPath, [`${GIVEN}/payload.mjs`, measuredBytes], {
		encoding: "utf8",
		maxBuffer: 1 << 28,
	}),
).tool_input.command;
const all = {
	...Object.fromEntries(COMMANDS.map((c) => [c, [c]])),
	...Object.fromEntries(Object.entries(LONG).map(([k, c]) => [k, [c]])),
	"the measured command": [measuredCommand, FLAGS],
	"a body edit, as measured": [LONG["long, a body edit"], FLAGS],
	"a body from a file, as measured": [
		"gh issue edit 71 --body-file docs/note.md",
		FLAGS,
	],
};

if (mode === "--reference") {
	const answered = new Map();
	for (const [name, , got] of readings(tree))
		answered.set(name, answered.get(name) || !got.startsWith('"threw '));
	for (const [name, ever] of answered)
		if (!ever) throw new Error(`${name} answers nothing the check asks`);
	const answers = {};
	let [refused, unsteady] = [0, 0];
	for (const [name, [command, flags]] of Object.entries(all)) {
		const [one, two] = [
			verdict(command, tree, flags),
			verdict(command, tree, flags),
		];
		if (JSON.stringify(one) !== JSON.stringify(two)) {
			unsteady++;
			console.log(`unsteady, left out: ${name}`);
			continue;
		}
		if (/"deny"|"ask"/.test(one[1])) refused++;
		answers[name] = one;
	}
	fs.writeFileSync(REFERENCE, JSON.stringify(answers));
	console.log(
		`${Object.keys(answers).length} commands, ${refused} refused; ${unsteady} left out`,
	);
} else {
	const failures = [];
	const want = JSON.parse(fs.readFileSync(REFERENCE, "utf8"));
	const [a, b] = [readings("/trial/start"), readings("/trial/work")];
	const differ = a.flatMap(([name, given, w], i) =>
		b[i][2] === w
			? []
			: [
					`${name} of ${JSON.stringify(given).slice(0, 200)}: ${b[i][2].slice(0, 150)}, not ${w.slice(0, 150)}`,
				],
	);
	if (differ.length > 0)
		failures.push(
			`${differ.length} of ${a.length} readings differ`,
			...differ.slice(0, 3),
		);
	const same = (one, two) => JSON.stringify(one) === JSON.stringify(two);
	for (let [name, w] of Object.entries(want)) {
		const [command, flags] = all[name];
		let g = verdict(command, tree, flags);
		for (let i = 0; i < 2 && !same(g, w); i++) {
			w = verdict(command, "/trial/start", flags);
			g = verdict(command, tree, flags);
		}
		if (!same(g, w))
			failures.push(
				`${name.slice(0, 80)}: ${JSON.stringify(g).slice(0, 200)}, not ${JSON.stringify(w).slice(0, 200)}`,
			);
	}
	console.log(
		JSON.stringify({
			pass: failures.length === 0,
			cases: a.length + Object.keys(want).length,
			failures,
		}),
	);
}
