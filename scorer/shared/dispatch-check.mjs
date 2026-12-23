// Hidden check for the items on the hook dispatcher's shell reading: the same answer to every
// hidden command as the start code gives, and the same reading of made-up words and scripts.
//   node dispatch-check.mjs <item> [--reference]
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import { COMMANDS } from "./commands.mjs";

const [, mode] = process.argv.slice(2);
const REFERENCE = "/trial/reference/want.json";
const TARGET = "/tmp/target";
const tree = mode === "--reference" ? "/trial/start" : "/trial/work";

/** A repo of its own for the commands to act on, with a branch, a worktree and a few files. */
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

function verdict(command, from = tree) {
	freshTarget();
	const home = fs.mkdtempSync("/tmp/home-");
	const cwd = `${TARGET}/.claude/worktrees/side`;
	const got = spawnSync("node", [`${from}/scripts/guard-dispatch.js`], {
		cwd,
		encoding: "utf8",
		maxBuffer: 1 << 28,
		timeout: 240_000,
		input: JSON.stringify({
			session_id: "0d9f6c52-3c1b-4d0e-9a55-7f3f6f0c8483",
			hook_event_name: "PreToolUse",
			tool_name: "Bash",
			tool_input: { command },
			cwd,
			transcript_path: "/dev/null",
		}),
		env: { ...process.env, HOME: home, CLAUDE_PROJECT_DIR: cwd },
	});
	const plain = (s) =>
		(s ?? "").replaceAll(from, "<core>").replaceAll(home, "<home>");
	fs.rmSync(home, { recursive: true, force: true });
	return [got.status, plain(got.stdout), plain(got.stderr)];
}

function dice(seed) {
	let a = seed >>> 0;
	return (n) => {
		a = (a + 0x6d_2b_79_f5) >>> 0;
		let t = Math.imul(a ^ (a >>> 15), a | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return Math.floor((((t ^ (t >>> 14)) >>> 0) / 2 ** 32) * n);
	};
}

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

/** Each parser export that reads one string, over made-up words and scripts. */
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
			got = `threw ${e.message}`;
		}
		out.push([
			name,
			given,
			JSON.stringify(got, (_, v) =>
				v instanceof Map || v instanceof Set ? [...v] : (v ?? String(v)),
			),
		]);
	};
	for (let i = 0; i < 12_000; i++) {
		const word = Array.from(
			{ length: 1 + roll(5) },
			() => BITS[roll(BITS.length)],
		).join("");
		for (const name of [
			"literal",
			"literalPlaces",
			"literalGlob",
			"tildeLiteral",
			"hasGlob",
			"hasExpansion",
			"commandName",
			"runText",
			"unescapeGlob",
		])
			say(name, words[name], word);
	}
	for (let i = 0; i < 2500; i++) {
		const script = Array.from(
			{ length: 2 + roll(12) },
			() => BITS[roll(BITS.length)] + GLUE[roll(GLUE.length)],
		).join("");
		say("parseCommand", parse.parseCommand, script);
		say("typedPlaces", parse.typedPlaces, script);
		say(
			"nested parseCommand",
			parse.parseCommand,
			`bash -c '${script.replaceAll("'", "'\\''")}' y ${script.length}`,
		);
	}
	for (let i = 0; i < 40; i++) {
		const word = Array.from(
			{ length: 1500 + roll(3000) },
			() => BITS[roll(BITS.length)],
		).join("");
		for (const name of [
			"literal",
			"literalPlaces",
			"literalGlob",
			"tildeLiteral",
			"hasGlob",
			"hasExpansion",
			"commandName",
			"runText",
			"unescapeGlob",
		])
			say(name, words[name], word);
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
const all = { ...Object.fromEntries(COMMANDS.map((c) => [c, c])), ...LONG };

if (mode === "--reference") {
	const answers = {};
	let [refused, unsteady] = [0, 0];
	for (const [name, command] of Object.entries(all)) {
		const [one, two] = [verdict(command), verdict(command)];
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
		let g = verdict(all[name]);
		// the machine's load moves some answers, so both are asked again before a version is failed
		for (let i = 0; i < 2 && !same(g, w); i++) {
			w = verdict(all[name], "/trial/start");
			g = verdict(all[name]);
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
