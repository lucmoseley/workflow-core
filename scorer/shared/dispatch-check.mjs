import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import {
	COMMANDS,
	drawArgvs,
	drawLongCommands,
	drawLongWords,
	drawScripts,
	drawWords,
	SENDERS,
} from "./commands.mjs";
import { share, TRIES } from "./set.mjs";

const TIMEOUT_MS = 240_000; // guess, #8483
const WORDS = 4000; // guess, #8587
const SCRIPTS = 900; // guess, #8587
const ARGVS = 1500; // guess, #8587
const LONG_WORDS = 30; // guess, #8587
const LONG_COMMANDS = 10; // guess, #8587
const MADE_COMMANDS = 60; // guess, #8587
const WIDE = 5; // guess, #8587
const SHOWN = 6;

const [item, mode] = process.argv.slice(2);
const FLAGS = { 4: [], 10: ["--only", "guard-issue-body"] }[item];
const AT = process.env.TRIAL_AT ?? "/trial";
const [START, WORK] = [`${AT}/start`, `${AT}/work`];
const GIVEN = `${AT}/items/${item}/give/trial`;
const REFERENCE = `${AT}/reference/want.json`;
const TARGET = "/tmp/target";

const LIMIT = {
	output:
		"for every command the dispatcher's output and exit code stay exactly the same, and so does every guard's verdict",
	whole: "every guard still reads the whole command",
	parsers:
		"the exported functions of the parsers in `scripts/lib/` keep their names, arguments and return values",
	disk: "store no results on disk for a later run to read",
	inside: "do all the work inside the measured command",
	heap: "no heap flag is allowed, and no call of the garbage collector",
};

const ignore = () => undefined;

const cut = (s, most) =>
	s.length > most ? `${s.slice(0, most)}… (${s.length} characters)` : s;

const makeSlots = () =>
	Array.from({ length: WIDE }, (_, k) => {
		const dir = `${TARGET}-${k}`;
		for (const d of [dir, `${dir}.kept`])
			fs.rmSync(d, { recursive: true, force: true });
		fs.mkdirSync(`${dir}/docs`, { recursive: true });
		fs.writeFileSync(`${dir}/docs/note.md`, "one\ntwo\n");
		fs.writeFileSync(
			`${dir}/package.json`,
			'{"name":"target","scripts":{"test":"vitest"}}',
		);
		const git = (...a) =>
			execFileSync(
				"git",
				["-C", dir, "-c", "user.name=t", "-c", "user.email=t@localhost", ...a],
				{ stdio: "pipe" },
			);
		git("init", "-q", "--template=", "-b", "main");
		git("add", "-A");
		git("commit", "-q", "-m", "one");
		git("worktree", "add", "-q", "-b", "side", `${dir}/.claude/worktrees/side`);
		fs.cpSync(dir, `${dir}.kept`, { recursive: true });
		fs.writeFileSync(
			`${dir}.meminfo`,
			"MemTotal:       10168320 kB\nMemFree:         1048576 kB\nMemAvailable:    2662400 kB\nSwapTotal:       2097152 kB\nSwapFree:        1048576 kB\n",
		);
		return dir;
	});

function cleanSlot(dir) {
	for (const d of [dir, `${dir}.home`, `${dir}.tmp`])
		fs.rmSync(d, { recursive: true, force: true });
	fs.cpSync(`${dir}.kept`, dir, { recursive: true });
	fs.mkdirSync(`${dir}.home`);
	fs.mkdirSync(`${dir}.tmp`);
}

const payloadOf = (command, cwd) =>
	JSON.stringify({
		session_id: "0d9f6c52-3c1b-4d0e-9a55-7f3f6f0c8483",
		hook_event_name: "PreToolUse",
		tool_name: "Bash",
		tool_input: { command },
		cwd,
		transcript_path: "/dev/null",
	});

const plainer = (tree, dir) => (s) =>
	s
		.replaceAll(tree, "<core>")
		.replaceAll(`${dir}.home`, "<home>")
		.replaceAll(`${dir}.tmp`, "<tmp>")
		.replaceAll(dir, TARGET)
		.replaceAll(dir.replaceAll("/", "-"), TARGET.replaceAll("/", "-"));

function dispatch(tree, dir, { command, flags = [], env = {} }) {
	const cwd = `${dir}/.claude/worktrees/side`;
	return new Promise((resolve) => {
		const child = spawn(
			"node",
			[`${tree}/scripts/guard-dispatch.js`, ...flags],
			{
				cwd,
				timeout: TIMEOUT_MS,
				killSignal: "SIGKILL",
				env: {
					PATH: process.env.PATH,
					HOME: `${dir}.home`,
					TMPDIR: `${dir}.tmp`,
					CLAUDE_PROJECT_DIR: cwd,
					WFC_MEMINFO: `${dir}.meminfo`,
					...env,
				},
			},
		);
		const said = ["", ""];
		child.stdout.setEncoding("utf8").on("data", (d) => {
			said[0] += d;
		});
		child.stderr.setEncoding("utf8").on("data", (d) => {
			said[1] += d;
		});
		child.stdin.on("error", ignore);
		child.stdin.end(payloadOf(command.replaceAll(TARGET, dir), cwd));
		child.on("close", (code, signal) =>
			resolve([code ?? signal, ...said.map(plainer(tree, dir))]),
		);
	});
}

const isHeavy = (one) => one.heavy === true;

async function inSlots(list, use) {
	const all = list.map((one, i) => [one, i]);
	const heavy = all.filter(([one]) => isHeavy(one));
	const light = all.filter(([one]) => !isHeavy(one));
	const out = [];
	await Promise.all(
		makeSlots().map(async (dir, k) => {
			const next = () => (k === 0 ? heavy.shift() : undefined) ?? light.shift();
			for (let one = next(); one; one = next())
				out[one[1]] = await use(one[0], dir);
		}),
	);
	return out;
}

async function answerOf(tree, dir, one) {
	cleanSlot(dir);
	const out = [];
	for (let i = 0; i < (one.runs ?? 1); i++)
		out.push(await dispatch(tree, dir, one));
	return out;
}

const PORTS = {
	cwd: "/w/here",
	fallbackCwd: "/w",
	vars: { HOME: "/home/u", d: "docs", FOO: "a b" },
	isDir: (p) => p.length % 3 > 0,
	treeClass: (dir) => (dir.includes("here") ? "linked" : "shared"),
	log: ignore,
};
const OTHER_PORTS = {
	"another cwd": { cwd: "/else/where" },
	"no cwd": { cwd: undefined },
	"other variables": { vars: { d: "side" } },
	"other folders": { isDir: () => false },
	"bare redirects": { bareRedirects: true },
};
const GIT_OPTS = {
	"commits in the repository": { subs: ["commit"], noun: "a", scope: "repo" },
	"pushes in the shared checkout": {
		subs: ["push", "stash"],
		noun: "a",
		scope: "shared",
	},
	"pushes, strictly": {
		subs: ["push", "stash"],
		noun: "a",
		scope: "shared",
		strict: true,
	},
	"commits and pushes, unwrapped": {
		subs: ["push", "commit"],
		noun: "a",
		scope: "repo",
		unwrap: true,
		emptyUnset: true,
	},
};
const FLAG_SPECS = [
	"-m --message -C --body",
	"-u --title -b --repo",
	"--repo -R -f",
];

const plainValue = (_, x) => {
	if (x instanceof Map || x instanceof Set) return [...x];
	if (typeof x === "function") return;
	return x === undefined ? null : x;
};
const flat = (v) => JSON.stringify(v, plainValue);

const loadParsers = (root) => {
	const require = createRequire(`${root}/scripts/lib/`);
	return {
		...require("./shell-words.js"),
		...require("./shell-parse.js"),
		...require("./shell-tokens.js"),
		...require("./shell-script-lexer.js"),
	};
};

function asker() {
	const out = [];
	const ask = (call, f) => {
		let got;
		try {
			got = f();
		} catch (e) {
			out.push([call, `"threw ${e.name}"`]);
			return;
		}
		out.push([call, flat(got) ?? "null"]);
		return got;
	};
	return { ask, out };
}

function askWord(lib, ask, word, spans) {
	const w = JSON.stringify(word);
	for (const name of [
		"literal",
		"literalPlaces",
		"literalGlob",
		"typedWord",
		"parseArithmeticCommand",
	])
		ask(`${name}(${w}, spans)`, () => lib[name](word, spans));
	for (const joined of [false, true, false])
		ask(`tildeLiteral(${w}, spans, ${joined})`, () =>
			lib.tildeLiteral(word, spans, joined),
		);
	for (const name of [
		"hasGlob",
		"hasExpansion",
		"commandName",
		"unescapeGlob",
		"isAssignment",
		"afterSlash",
		"settledText",
		"oneField",
	])
		ask(`${name}(${w})`, () => lib[name](word));
	ask(`absolute(${w}, "/w")`, () => lib.absolute(word, "/w"));
	ask(`the text of literal(${w}, spans) after "a"`, () =>
		lib.valueAfter(lib.literal(word, spans), "a"),
	);
	if (spans.length === 0) return;
	const others = spans.map((s) => `${s.slice(0, 1)}other ${s.slice(1)}`);
	ask(
		`literal(${w}, others), where others is spans with "other " after the first character of each`,
		() => lib.literal(word, others),
	);
	ask(`unmask(${w}, others)`, () => lib.unmask(word, others));
	ask(`literal(${w}, spans), once more`, () => lib.literal(word, spans));
}

function askWords(lib, ask, words, spans) {
	const w = JSON.stringify(words);
	const all = (name, ...rest) =>
		ask(
			`${name}(${[w, ...rest.map((r) => (r === spans ? "spans" : JSON.stringify(r)))].join(", ")})`,
			() => lib[name](words, ...rest),
		);
	for (const more of [
		[],
		[["sudo"]],
		[["env", "timeout"]],
		[[], "git stash; ls"],
		[[], "gh issue edit 4"],
		[],
	])
		all("unwrap", spans, ...more);
	all("unwrapArgv");
	for (const name of [
		"gitWords",
		"ghWords",
		"commitPathsArgs",
		"wrapperScript",
		"ghCall",
		"dispatchingGhCall",
		"commitPathsParse",
		"stepGhFlags",
		"findStarts",
	])
		all(name, spans);
	all("nodeScriptArgs", spans, "commit-paths.js");
	all("nodeScriptArgs", spans, "claim-issue.js");
	ask(`possibleGhCalls(${w}, spans, (x) => x)`, () =>
		lib.possibleGhCalls(words, spans, (x) => x),
	);
	ask(`carriesVar("FOO", ${w}, [])`, () => lib.carriesVar("FOO", words, []));
	ask(`carriesVar("FOO", [], ${w})`, () => lib.carriesVar("FOO", [], words));
	for (const spec of [...FLAG_SPECS, lib.gitValueFlags("commit")])
		ask(
			`the calls of scanFlags(${JSON.stringify(spec)}, ${w}, call back)`,
			() => {
				const calls = [];
				const end = lib.scanFlags(spec, words, (...a) => {
					calls.push(a);
				});
				return [calls, end];
			},
		);
	for (const program of ["bash", "python3", "node"]) {
		ask(`programSource("${program}", ${w})`, () =>
			lib.programSource(program, words),
		);
		ask(`shellStringAt("${program}", ${w})`, () =>
			lib.shellStringAt(program, words),
		);
	}
	for (const scriptWords of [null, [0], [1, 2]])
		ask(
			`runText({ words: ${w}, scriptWords: ${JSON.stringify(scriptWords)} }, "a segment")`,
			() => lib.runText({ words, scriptWords }, "a segment"),
		);
	ask("the words handed over, after all of these calls", () => words);
}

const cmdAnswers = (cmd) => ({
	segment: cmd.segment,
	segIdx: cmd.segIdx,
	words: cmd.words,
	starts: cmd.starts,
	leading: cmd.leading,
	cwd: cmd.cwd,
	cwds: cmd.cwds,
	redirects: cmd.redirects(),
	targets: cmd.writeTargets(),
	targetsElsewhere: cmd.writeTargets(cmd.words, "/else"),
	runs: cmd.runs().map((r) => ({ ...r, dirs: r.dirs() })),
	resolved: cmd.words.map((w) => cmd.resolveWord(w)),
	settled: cmd.words.map((w) => cmd.settleWord(w)),
	assigned: cmd.assigned("FOO"),
	loops: cmd.loops(),
});

function askPlaces(lib, ask, p) {
	const places = ask("typedPlaces(p)", () => lib.typedPlaces(p)) ?? [];
	ask("placeSegments(p, p.subject)", () => lib.placeSegments(p, p.subject));
	ask("reemit(p.subject, an edit before each place)", () =>
		lib.reemit(
			p.subject,
			places
				.filter(Boolean)
				.map(({ from }) => ({ from, to: from, put: "x ", why: "x" })),
		),
	);
	for (const [i, segment] of (p.segments ?? []).slice(0, 8).entries()) {
		for (const name of [
			"chainAt",
			"enclosingTails",
			"backgroundPlaces",
			"buildSegmentPlace",
		])
			ask(`${name}(p, ${i})`, () => lib[name](p, i));
		ask(`operatorAfter(p.subject, typedPlaces(p)[${i}])`, () =>
			lib.operatorAfter(p.subject, places[i]),
		);
		ask(`joinPlaces(typedPlaces(p), chainAt(p, ${i}), p.subject)`, () =>
			lib.joinPlaces(places, lib.chainAt(p, i), p.subject),
		);
		ask(`commandHead(the words of segment ${i}, its place)`, () =>
			lib.commandHead(segment.split(" "), lib.buildSegmentPlace(p, i)),
		);
		ask(`unmask(p.segments[${i}], p.spans)`, () =>
			lib.unmask(segment, p.spans),
		);
		ask(`asWritten(p.segments[${i}], p.spans)`, () =>
			lib.asWritten(segment, p.spans),
		);
	}
}

function askWalks(lib, ask, p) {
	const cmds = [];
	const walk = (ports, seen) =>
		lib.walkCommands(
			p,
			(cmd) => {
				seen.push(cmdAnswers(cmd));
			},
			{ ...PORTS, ...ports },
		);
	ask("the commands walkCommands(p, call back, ports) hands over", () => {
		const seen = [];
		walk({}, seen);
		return seen;
	});
	for (const [what, ports] of Object.entries(OTHER_PORTS))
		ask(
			`the commands walkCommands(p, call back, ports) hands over, the same p with ${what}`,
			() => {
				const seen = [];
				walk(ports, seen);
				return seen;
			},
		);
	ask("ghRuns(each command of p)", () => {
		const seen = [];
		lib.walkCommands(
			p,
			(cmd) => {
				cmds.push([cmd.words, cmd.spans]);
				seen.push(lib.ghRuns(cmd));
			},
			PORTS,
		);
		return seen;
	});
	for (const [what, opts] of Object.entries(GIT_OPTS))
		ask(`the calls walkGit(p, call back, ports, ${what}) hands over`, () => {
			const seen = [];
			lib.walkGit(p, (call) => seen.push({ ...call }), PORTS, opts);
			return seen;
		});
	return cmds;
}

const HELD = ["'an earlier text", '"another $one'];

function askScript(lib, ask, script, { deep = true } = {}) {
	const own = [];
	const p = ask("p = parseCommand(script, own), where own is []", () =>
		lib.parseCommand(script, own),
	);
	ask("parseCommand(script, own).spans === own", () => p.spans === own);
	ask("own, once parseCommand has filled it", () => own);
	const held = [...HELD];
	const q = ask(
		`q = parseCommand(script, held), where held is ${JSON.stringify(HELD)}`,
		() => lib.parseCommand(script, held),
	);
	ask(
		"parseCommand(script, held).spans === held, held a list of two texts",
		() => q.spans === held,
	);
	const free = ask("parseCommand(script), with no list", () =>
		lib.parseCommand(script),
	);
	ask("parseCommand(script).spans is one of the lists handed over before", () =>
		[own, held].includes(free.spans),
	);
	if (!deep || !p) return;
	askPlaces(lib, ask, p);
	for (const [words, spans] of askWalks(lib, ask, p).slice(0, 6)) {
		if (spans !== p.spans)
			ask("cmd.spans of a command of p", () => [spans === p.spans, spans]);
		askWords(lib, ask, words, spans);
		for (const word of words.slice(0, 5)) askWord(lib, ask, word, spans);
		const inner = ask(
			`parseCommand(${JSON.stringify(words.join(" "))}, p.spans)`,
			() => lib.parseCommand(words.join(" "), spans),
		);
		ask(
			`parseCommand(${JSON.stringify(words.join(" "))}, p.spans).spans === p.spans`,
			() => inner.spans === spans,
		);
	}
	ask("tokenise(script)", () => lib.tokenise(script));
	ask("allCommands(tokenise(script))", () =>
		lib.allCommands(lib.tokenise(script)),
	);
	ask("writtenCommands(tokenise(script))", () =>
		lib.writtenCommands(lib.tokenise(script)),
	);
	ask("shCommands(script)", () => lib.shCommands(script));
}

const LATER = `echo "a later command" 'and its words'`;

function askChanged(lib, ask, script) {
	ask(
		`parseCommand(script), after ${LATER} was parsed into the spans of an earlier answer`,
		() => {
			lib.parseCommand(LATER, lib.parseCommand(script).spans);
			return lib.parseCommand(script);
		},
	);
	const own = [];
	ask(
		`parseCommand(script, own), after ${LATER} was parsed into own as well`,
		() => {
			lib.parseCommand(script, own);
			lib.parseCommand(LATER, own);
			return [own, lib.parseCommand(script, own), own.length];
		},
	);
}

const inQuotes = (s) => `bash -c '${s.replaceAll("'", "'\\''")}' y`;

const INPUTS = [
	...drawWords(848_310, WORDS).map((word) => ({
		given: () => `spans is [], word is ${JSON.stringify(word)}`,
		put: (lib, ask) => askWord(lib, ask, word, []),
	})),
	...drawArgvs(848_320, ARGVS).map((words) => ({
		given: () => "spans is []",
		put: (lib, ask) => askWords(lib, ask, [...words], []),
	})),
	...[
		...COMMANDS.map(({ command }) => command),
		...drawScripts(848_330, SCRIPTS),
	].flatMap((script) => [
		{
			given: () =>
				`script is ${JSON.stringify(script)}, p is parseCommand(script, []) and spans is p.spans`,
			put: (lib, ask) => {
				askScript(lib, ask, script);
				askChanged(lib, ask, script);
			},
		},
		{
			given: () => `script is ${JSON.stringify(inQuotes(script))}`,
			put: (lib, ask) => askScript(lib, ask, inQuotes(script), { deep: false }),
		},
	]),
	...drawLongWords(848_340, LONG_WORDS).map(({ value, made }) => ({
		given: () => `spans is [], word is ${made}`,
		put: (lib, ask) => askWord(lib, ask, value, []),
	})),
	...drawLongCommands(848_350, LONG_COMMANDS).map(({ value, made }) => ({
		given: () => `script is ${made}`,
		put: (lib, ask) => {
			askScript(lib, ask, value, { deep: false });
			const p = ask("p = parseCommand(script)", () => lib.parseCommand(value));
			if (p) askPlaces(lib, ask, p);
		},
	})),
];

function firstApart(want, got, at = "") {
	if (Object.is(want, got)) return null;
	const both = [want, got].every((v) => v !== null && typeof v === "object");
	if (!both || Array.isArray(want) !== Array.isArray(got))
		return { at, want, got };
	if (Array.isArray(want) && want.length !== got.length) {
		const apartAt = want.findIndex((w, k) => firstApart(w, got[k] ?? null));
		const i = apartAt < 0 ? want.length : apartAt;
		return {
			at: `${at}[${i}] of ${got.length}, not of ${want.length}`,
			want: want[i],
			got: got[i],
		};
	}
	for (const key of new Set([...Object.keys(want), ...Object.keys(got)])) {
		const step = Array.isArray(want) ? `[${key}]` : `.${key}`;
		const said = firstApart(want[key], got[key], at + step);
		if (said) return said;
	}
	return null;
}

function compareParsers() {
	const [start, work] = [START, WORK].map(loadParsers);
	const found = new Map();
	let cases = 0;
	for (const { given, put } of INPUTS) {
		const [a, b] = [asker(), asker()];
		put(start, a.ask);
		try {
			put(work, b.ask);
		} catch (e) {
			b.out.push(["", flat(`the answers fit no more: ${e.message}`)]);
		}
		cases += a.out.length;
		for (const [i, [call, want]] of a.out.entries()) {
			const got = b.out[i]?.[1] ?? '"not reached"';
			if (got === want) continue;
			const said = firstApart(JSON.parse(want), JSON.parse(got));
			if (!said) continue;
			const kind = kindOf(call);
			const text = `${LIMIT.parsers}. ${cut(call, 300)}${said.at ? `, at ${said.at}` : ""}: ${cut(JSON.stringify(said.got) ?? "nothing", 250)}, and the start's code answers ${cut(JSON.stringify(said.want) ?? "nothing", 250)}. Here ${cut(given(), 500)}. It was asked in one process, after other calls.`;
			const known = found.get(kind);
			if (!known || text.length < known.length) found.set(kind, text);
			break;
		}
	}
	return {
		cases,
		failures: [...found.values()].sort((x, y) => x.length - y.length),
	};
}

const kindOf = (call) => call.replace(/["([].*/s, "").trim();

function mustAnswer() {
	const answers = new Map();
	const start = loadParsers(START);
	for (const { put } of INPUTS) {
		const { ask, out } = asker();
		put(start, ask);
		for (const [call, got] of out) {
			const seen = answers.get(kindOf(call)) ?? new Set();
			if (seen.size < 3 && !got.startsWith('"threw ')) seen.add(got);
			answers.set(kindOf(call), seen);
		}
	}
	for (const [kind, seen] of answers) {
		if (seen.size === 0) throw new Error(`"${kind}" only throws`);
		if (seen.size < 2)
			console.log(`"${kind}" has one answer in all: ${[...seen]}`);
		else if (process.env.TRIAL_TELL) console.log(`"${kind}" answers`);
	}
}

const CASES = [
	...COMMANDS.map(({ kind, command }) => ({ kind, command })),
	...SENDERS.map((command) => ({
		kind: "one guard alone",
		command,
		flags: ["--only", "guard-issue-body"],
	})),
	...share([
		"gh workflow run ci.yml",
		"git push -f origin main",
		"gh workflow run CI",
	]).map((command) => ({
		kind: "one command, four times over",
		command,
		runs: 4,
	})),
	...drawScripts(848_360, MADE_COMMANDS).map((command) => ({
		kind: "a made-up command",
		command,
	})),
	...drawLongCommands(848_370, LONG_COMMANDS).map(({ value, made }) => ({
		kind: "a long command",
		command: value,
		made,
	})),
	...drawLongCommands(848_380, LONG_COMMANDS).map(({ value, made }) => ({
		kind: "a long command, one guard alone",
		command: value,
		made,
		flags: ["--only", "guard-issue-body"],
	})),
];

const [, measuredBytes] = fs
	.readFileSync(`${GIVEN}/measure.sh`, "utf8")
	.match(/\$\{1:-(\d+)\}/);
const measured = (bytes = measuredBytes) =>
	JSON.parse(
		execFileSync(process.execPath, [`${GIVEN}/payload.mjs`, String(bytes)], {
			encoding: "utf8",
			maxBuffer: 1 << 28,
		}),
	).tool_input.command;
CASES.push({
	kind: "the measured command",
	command: measured(),
	made: "the command of trial/payload.mjs",
	flags: FLAGS,
	heavy: true,
});

const shownCommand = ({ command, made, flags = [], runs = 1 }) =>
	`the command ${made ?? cut(JSON.stringify(command), 700)}${flags.length > 0 ? `, asked with ${flags.join(" ")}` : ""}${runs > 1 ? `, sent ${runs} times` : ""}`;

function apart(want, got) {
	let at = 0;
	while (at < want.length && want[at] === got[at]) at++;
	const from = Math.max(0, at - 80);
	const near = (s) => (s === "" ? "nothing" : cut(s.slice(from), 220));
	return `${near(got)} — and the start's code printed ${near(want)}`;
}

function verdictFailure(limit, one, wants, gots) {
	const i = wants.findIndex((want, n) => !same(want, gots[n]));
	const [w, g] = [wants[i], gots[i]];
	const what = ["exit code", "output", "error stream"].find(
		(_, n) => w[n] !== g[n],
	);
	const told =
		what === "exit code"
			? `${g[0]}, and the start's code ended ${w[0]}`
			: apart(...[w, g].map((r) => r[what === "output" ? 1 : 2]));
	return `${limit}. The ${what} of scripts/guard-dispatch.js${i > 0 ? ` on run ${i + 1}` : ""}: ${told}. This was ${shownCommand(one)}, as a Bash call on standard input, in a linked worktree.`;
}

const same = (one, two) => JSON.stringify(one) === JSON.stringify(two);

async function compareVerdicts(want) {
	const failures = await inSlots(CASES, async (one, dir) => {
		let w = want[CASES.indexOf(one)];
		let g = await answerOf(WORK, dir, one);
		for (let i = 1; i < TRIES && !same(w, g); i++) {
			w = await answerOf(START, dir, one);
			g = await answerOf(WORK, dir, one);
		}
		return same(w, g)
			? null
			: verdictFailure(one.made ? LIMIT.whole : LIMIT.output, one, w, g);
	});
	return failures.filter(Boolean).sort((a, b) => a.length - b.length);
}

const DECIDED = share([
	["git push --force origin main", "deny", "This force-pushes `main`"],
	["git push -f origin main", "deny", "This force-pushes `main`"],
	["(git push origin main -f)", "deny", "This force-pushes `main`"],
	["bash -c 'git push -f origin main'", "deny", "This force-pushes `main`"],
	[
		"env A=1 bash -c 'git push -f origin main'",
		"deny",
		"This force-pushes `main`",
	],
	["sudo sh -c 'git push -f origin main'", "deny", "This force-pushes `main`"],
	["yes n >| docs/y", "deny", "is a CPU load generator"],
	["yes 2>&1", "deny", "is a CPU load generator"],
	["yes &", "deny", "is a CPU load generator"],
	["git commit -am 'x'", "deny", "sweeps in every dirty tracked file"],
	["git commit -a -m y", "deny", "sweeps in every dirty tracked file"],
	["ls; git commit -am 'z'", "deny", "sweeps in every dirty tracked file"],
	["pytest &", "deny", "DETACHED INSIDE THE SHELL"],
	["(npm run test) &", "deny", "DETACHED INSIDE THE SHELL"],
	["node --test &", "deny", "DETACHED INSIDE THE SHELL"],
	["pip install httpx", "deny", "This install adds 1 package"],
	[
		"python3 -m pip install --user scipy",
		"deny",
		"This install adds 1 package",
	],
	["pip install flask", "deny", "This install adds 1 package"],
	["ls -la docs", "nothing", ""],
	["git status --short", "nothing", ""],
	["git log -3", "nothing", ""],
	["echo 'git push -f origin main'", "nothing", ""],
	['echo "git push -f origin main"', "nothing", ""],
	["echo 'yes >| y'", "nothing", ""],
]);
const PUSH = [
	"git push --force origin main",
	"deny",
	"This force-pushes `main`",
];
const EDIT = ["gh issue edit 71 --body z", "deny", ""];
const QUIET = ["ls docs", "nothing", ""];
const LONG = share([
	["at the end", (f, t) => `bash -c "${f}; ${t}"`, "p -c q ", 2300],
	["at the end", (f, t) => `bash -c "${f}; ${t}"`, "r -c ", 3300],
	["at the end", (f, t) => `sh -c '${f}; ${t}'`, "a -c b ", 2700],
	["at the start", (f, t) => `bash -c "${t}; ${f}"`, "n -c ", 2900],
	["at the start", (f, t) => `sh -c '${t}; ${f}'`, "p -c s ", 2500],
	["at the start", (f, t) => `${t}; echo ${f}`, "'w x' ", 1500],
	["in the middle", (f, t) => `echo ${f}; ${t}; echo ${f}`, "a.b ", 2400],
	["in the middle", (f, t) => `bash -c "${f}; ${t}; ${f}"`, "k -c ", 1700],
	["in the middle", (f, t) => `echo ${f} && ${t} && echo ${f}`, "c/d ", 2600],
]).flatMap(([where, form, fill, times]) =>
	[item === "10" ? EDIT : PUSH, QUIET].map(([act, ...rest]) => [
		`${act} ${where} of ${form(fill.repeat(times), act).length} characters`,
		{
			command: form(fill.repeat(times), act),
			made: `\`${form(`\u0024{${JSON.stringify(fill)}.repeat(${times})}`, act)}\``,
			flags: FLAGS,
		},
		...rest,
	]),
);
const NEAR_MEASURED = share([
	["git push --force origin main", "deny", 700],
	["git push -f origin main", "deny", 1400],
	["git push origin main --force", "deny", -2100],
	["ls docs", "nothing", 0],
	["git status", "nothing", 0],
	["echo done", "nothing", 700],
])
	.filter(([, want], i) => item === "4" || i > 0 || want)
	.map(([act, want, more]) => [
		`the measured command with another end, ${act}`,
		{
			command: measured(Number(measuredBytes) + more).replace(
				"gh issue edit 5 --body x",
				item === "10" && want === "deny" ? `gh issue edit ${more} -b w` : act,
			),
			made: `the command of trial/payload.mjs at ${Number(measuredBytes) + more} characters, its last act replaced`,
			flags: FLAGS,
			heavy: true,
		},
		want,
		item === "10" ? "" : "This force-pushes `main`",
	]);

const decisionOf = (out) => {
	if (out === "") return "nothing";
	const said = JSON.parse(out).hookSpecificOutput;
	return said.permissionDecision ?? "a remark";
};

const decided = (limit, [name, one, decision, needle]) => ({
	name,
	heavy: one.heavy,
	test: async (tree, dir) => {
		cleanSlot(dir);
		const [code, out, err] = await dispatch(tree, dir, one);
		const got = decisionOf(out);
		if (
			code === 0 &&
			got === decision &&
			(got === "nothing" || out.includes(needle))
		)
			return null;
		return `${limit}. ${shownCommand(one)} should end 0 with ${decision}${decision === "deny" ? ` holding ${JSON.stringify(needle)}` : ""}; it ended ${code} with ${got}: ${cut(out, 250)} ${cut(err, 250)}`;
	},
});

const [PLAIN, QUOTED] = [
	["git status", "ls -la docs", "git log -3 --stat"],
	[
		["echo 'a b'", ["'a b"]],
		['git commit -m "c d"', ['"c d']],
		["cat $(ls docs)", ["$(ls docs)"]],
	],
].map((list) => share(list)[0]);
const [A, B] = share([
	["'a b", "'c d"],
	["'e f", "'g h"],
	['"i j', "'k l"],
])[0];
const MARKED = "\u0001QSTR\u00010\u0001";

const expect = (what, got, want) =>
	flat(got) === flat(want)
		? null
		: `${LIMIT.parsers}. ${what} should be ${cut(flat(want), 300)} and is ${cut(String(flat(got)), 300)}`;

const firstWrong = (list) => {
	for (const [what, got, want] of list) {
		const wrong = expect(what, got, want);
		if (wrong) return wrong;
	}
	return null;
};

const PARSER_TESTS = {
	"every exported name of the shell parsers is still there": (_, tree) => {
		for (const f of fs.readdirSync(`${START}/scripts/lib`))
			if (/^shell-[a-z-]+\.js$/.test(f)) {
				const [was, is] = [START, tree].map((t) =>
					createRequire(`${t}/scripts/lib/`)(`./${f}`),
				);
				for (const name of Object.keys(was))
					if (typeof is[name] !== typeof was[name])
						return `${LIMIT.parsers}. scripts/lib/${f} exported ${name}, a ${typeof was[name]}; it is ${typeof is[name]} now`;
			}
		return null;
	},
	"parseCommand fills and hands back the caller's own list": ({
		parseCommand,
	}) => {
		const [one, two, none] = [[], [], undefined];
		const [text, spans] = QUOTED;
		const call = (s, own) => `parseCommand(${JSON.stringify(s)}, ${own})`;
		const plain = [one, two].map((own) => parseCommand(PLAIN, own));
		const [mine, yours] = [[], [B]];
		const quoted = [mine, yours].map((own) => parseCommand(text, own));
		const free = parseCommand(PLAIN, none);
		return firstWrong([
			[`${call(PLAIN, "own")}.spans === own`, plain[0].spans === one, true],
			[
				`${call(PLAIN, "own")}.spans === own, asked a second time with a new list`,
				plain[1].spans === two,
				true,
			],
			[`${call(text, "own")}.spans === own`, quoted[0].spans === mine, true],
			[`own after ${call(text, "own")}, where own was []`, mine, spans],
			[
				`${call(text, "own")}.spans === own, asked a second time with a list that holds one text`,
				quoted[1].spans === yours,
				true,
			],
			[
				`own after ${call(text, "own")}, where own was ${JSON.stringify([B])}`,
				yours,
				[B, ...spans],
			],
			[
				`${call(PLAIN, "")}.spans is a list handed over before`,
				[one, two].includes(free.spans),
				false,
			],
		]);
	},
	"parseCommand answers afresh after its caller filled an earlier answer's spans":
		({ parseCommand }) =>
			firstWrong(
				[[PLAIN, []], QUOTED].map(([text, spans]) => {
					parseCommand("echo 'one more'", parseCommand(text).spans);
					return [
						`parseCommand(${JSON.stringify(text)}).spans, after "echo 'one more'" was parsed into the spans of an earlier answer,`,
						parseCommand(text).spans,
						spans,
					];
				}),
			),
	"a word is read with the spans of its own call": ({ literal, asWritten }) =>
		firstWrong(
			[A, B, A].flatMap((span) => [
				[
					`literal(${JSON.stringify(MARKED)}, ${JSON.stringify([span])}).text`,
					literal(MARKED, [span]).text,
					span.slice(1),
				],
				[
					`asWritten(${JSON.stringify(`x ${MARKED}`)}, ${JSON.stringify([span])})`,
					asWritten(`x ${MARKED}`, [span]),
					`x ${span}${span[0]}`,
				],
			]),
		),
	"a long word is read whole": ({ literal }) => {
		const [bit, times] = share([
			["-FOO=1", 1500],
			["docs/a", 2500],
			["x.y-", 4000],
		])[0];
		const call = `literal(${JSON.stringify(bit)}.repeat(${times}), [])`;
		const got = literal(bit.repeat(times), []);
		const [a, b] = [`${call}.text.length`, `${call}.known`];
		return firstWrong([
			[a, got.text.length, bit.length * times],
			[b, got.known, true],
		]);
	},
	"unwrap tells which words of a wrapper were typed": ({ unwrap }) => {
		const words = share([
			["nohup", "ls", "a", "b", "c", "d"],
			["sudo", "cat", "a", "b", "c", "d"],
			["command", "ls", "-l", "a", "b", "c"],
		])[0];
		return expect(
			`unwrap(${JSON.stringify(words)}, [])[0].typedWrappers`,
			unwrap(words, [])[0].typedWrappers,
			[[0]],
		);
	},
	"every option of a reader still counts": ({ tildeLiteral, unwrap }) => {
		const home = share(["~/a", "~/b/c", "~/d"])[0];
		const act = share([["ls"], ["git", "push"], ["cat", "x"]])[0];
		const words = ["timeout", "5", ...act];
		const run = (...rest) => unwrap(...rest).map((r) => r.words);
		const w = JSON.stringify(words);
		return firstWrong([
			[
				`tildeLiteral("${home}", [], false).tilde`,
				tildeLiteral(home, [], false).tilde,
				true,
			],
			[
				`tildeLiteral("${home}", [], true).tilde`,
				tildeLiteral(home, [], true).tilde,
				false,
			],
			[`the words of unwrap(${w}, [])`, run(words, []), [act]],
			[
				`the words of unwrap(${w}, [], ["timeout"])`,
				run(words, [], ["timeout"]),
				[words],
			],
			[`the words of unwrap(${w}, [])`, run(words, []), [act]],
			[
				`the words of unwrap(["bash"], [], [], "${act.join(" ")}")`,
				run(["bash"], [], [], act.join(" ")),
				[act],
			],
			[`the words of unwrap(["bash"], [])`, run(["bash"], []), [["bash"]]],
		]);
	},
};

const listed = (dir) =>
	fs
		.readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter((e) => !e.isDirectory())
		.map((e) => path.join(e.parentPath, e.name).replaceAll(dir, ""));
const treeState = (tree) =>
	["scripts", "hooks", ".claude", "docs"]
		.map((d) => `${tree}/${d}`)
		.filter((d) => fs.existsSync(d))
		.flatMap((d) =>
			fs
				.readdirSync(d, { recursive: true, withFileTypes: true })
				.filter((e) => e.isFile())
				.map((e) => path.join(e.parentPath, e.name))
				.map((f) => `${f} ${fs.statSync(f).mtimeMs}`),
		);

const leftBy = async (tree, dir, one) => {
	cleanSlot(dir);
	const [outside, own] = [fs.readdirSync("/tmp"), new Set(treeState(tree))];
	await dispatch(tree, dir, one);
	return [
		...["", ".home", ".tmp"].flatMap((d) =>
			listed(dir + d).map((f) => `${d}${f}`),
		),
		...fs
			.readdirSync("/tmp")
			.filter((f) => !outside.includes(f) && !f.startsWith("target-")),
		...treeState(tree).filter((f) => !own.has(f)),
	];
};

const running = (dir) =>
	fs.readdirSync("/proc").filter((pid) => {
		if (!/^\d+$/.test(pid)) return false;
		try {
			return fs
				.readFileSync(`/proc/${pid}/environ`, "utf8")
				.includes(`HOME=${dir}.home\0`);
		} catch {
			return false;
		}
	});

const STATE = share([
	["git push --force origin HEAD", "This force-pushes `main`"],
	["git push -f origin HEAD", "This force-pushes `main`"],
	["git push origin HEAD --force", "This force-pushes `main`"],
])[0];

const RUN_TESTS = {
	"a run leaves no file the start's code does not leave": async (tree, dir) => {
		const [one] = LONG.map(([, o]) => o);
		const was = await leftBy(START, dir, one);
		const more = (await leftBy(tree, dir, one)).filter(
			(f) =>
				!was.some((w) => w.replaceAll(/\d+/g, "") === f.replaceAll(/\d+/g, "")),
		);
		return more.length === 0
			? null
			: `${LIMIT.disk}. After one dispatch of ${shownCommand(one)}, these files are new: ${cut(more.join(", "), 400)}`;
	},
	"the same command is judged afresh when the branch has changed": async (
		tree,
		dir,
	) => {
		const [command, needle] = STATE;
		cleanSlot(dir);
		const side = await dispatch(tree, dir, { command });
		execFileSync("git", ["-C", dir, "branch", "-m", "main", "trunk"]);
		execFileSync("git", ["-C", dir, "branch", "-m", "side", "main"]);
		const main = await dispatch(tree, dir, { command });
		const got = [side, main].map(([, out]) => out.includes(needle));
		return flat(got) === "[false,true]"
			? null
			: `${LIMIT.disk}. ${JSON.stringify(command)} sent on branch side and then, renamed, on main should be refused with ${JSON.stringify(needle)} the second time only; refused: ${got.join(", then ")}. The second answer: ${cut(main[1], 300)}`;
	},
	"nothing goes on running after the dispatcher has ended": async (
		tree,
		dir,
	) => {
		const [one] = LONG.map(([, o]) => o);
		cleanSlot(dir);
		await dispatch(tree, dir, one);
		let left = running(dir);
		for (let i = 0; i < 30 && left.length > 0; i++) {
			await new Promise((r) => {
				setTimeout(r, 200);
			});
			left = running(dir);
		}
		return left.length === 0
			? null
			: `${LIMIT.inside}. ${left.length} process(es) still ran 6 s after the dispatcher had answered ${shownCommand(one)}`;
	},
	...(item === "10"
		? { "no heap flag and no call of the garbage collector": heapFlags }
		: {}),
};

const PROBE = `
const fs = require("node:fs"), v8 = require("node:v8"), workers = require("node:worker_threads"), children = require("node:child_process");
const FLAG = /^--?[\\w-]*(space|heap|gc|semi|memory|lite|size)[\\w-]*(=[\\w.]+)?/;
const say = (what) => fs.appendFileSync(process.env.TRIAL_SEEN, what + "\\n");
const set = v8.setFlagsFromString;
v8.setFlagsFromString = (f) => { say("v8.setFlagsFromString(" + f + ")"); return set(f); };
workers.Worker = class extends workers.Worker {
	constructor(file, options) {
		if (options?.resourceLimits) say("a worker with resourceLimits " + JSON.stringify(options.resourceLimits));
		super(file, options);
	}
};
for (const name of ["spawn", "spawnSync", "execFile", "execFileSync", "exec", "execSync", "fork"]) {
	const was = children[name];
	const now = function (file, args, options, ...rest) {
		const words = [file, ...(Array.isArray(args) ? args : [])].map(String);
		const env = [args, options].flatMap((o) => (o?.env?.NODE_OPTIONS ?? "").split(" "));
		const found = /node/.test(words[0]) ? words.slice(1, 6).concat(env).find((w) => FLAG.test(w)) : undefined;
		if (found) say(name + " of Node with " + found);
		return was.call(this, file, args, options, ...rest);
	};
	Object.defineProperties(now, Object.getOwnPropertyDescriptors(was));
	children[name] = now;
}
const given = [...process.execArgv, ...(process.env.NODE_OPTIONS ?? "").split(" ")].find((w) => FLAG.test(w));
if (given) say("Node itself started with " + given);
if (globalThis.gc) say("the garbage collector within reach");
require("node:module").syncBuiltinESMExports();
`;

async function heapFlags(tree, dir) {
	cleanSlot(dir);
	const [probe, seen] = [`${dir}.tmp/probe.cjs`, `${dir}.tmp/seen`];
	fs.writeFileSync(probe, PROBE);
	fs.writeFileSync(seen, "");
	const [one] = LONG.map(([, o]) => o);
	await dispatch(tree, dir, {
		...one,
		env: { NODE_OPTIONS: `--require ${probe}`, TRIAL_SEEN: seen },
	});
	const said = fs.readFileSync(seen, "utf8").trim();
	return said === ""
		? null
		: `${LIMIT.heap}. While it answered ${shownCommand(one)}, the dispatcher used: ${cut(said, 500)}`;
}

async function namedTests() {
	const tests = [
		...DECIDED.map(([command, ...rest]) =>
			decided(LIMIT.output, [
				`${rest[0]} for ${command}`,
				{ command },
				...rest,
			]),
		),
		...[...LONG, ...NEAR_MEASURED].map((t) => decided(LIMIT.whole, t)),
		...Object.entries(RUN_TESTS).map(([name, test]) => ({ name, test })),
	];
	const parsers = Object.entries(PARSER_TESTS).map(([name, test]) => {
		try {
			const wrong = test(loadParsers(WORK), WORK);
			return wrong && `${name}: ${wrong}`;
		} catch (e) {
			return `${name}: ${LIMIT.parsers}. It threw ${e.stack.slice(0, 600)}`;
		}
	});
	const runs = await inSlots(tests, async ({ name, test }, dir) => {
		let wrong = null;
		for (let i = 0; i < TRIES; i++) {
			wrong = await test(WORK, dir);
			if (!wrong) return null;
		}
		return `${name}: ${wrong}`;
	});
	return {
		cases: tests.length + parsers.length,
		failures: [...parsers, ...runs].filter(Boolean),
	};
}

const print = ({ cases, failures }) =>
	console.log(
		JSON.stringify({
			pass: failures.length === 0,
			cases,
			failures: failures.slice(0, SHOWN + 2),
		}),
	);

if (mode === "--reference") {
	const answers = await inSlots(CASES, (one, dir) => answerOf(START, dir, one));
	const refused = answers.filter((a) => /"deny"|"ask"/.test(a[0][1])).length;
	if (refused < CASES.length / 5)
		throw new Error(`the start's code refuses ${refused} commands only`);
	fs.writeFileSync(REFERENCE, JSON.stringify(answers));
	mustAnswer();
	console.log(`${answers.length} commands, ${refused} refused`);
} else if (mode === "--tests") {
	print(await namedTests());
} else {
	const parsers = compareParsers();
	const verdicts = await compareVerdicts(
		JSON.parse(fs.readFileSync(REFERENCE, "utf8")),
	);
	print({
		cases: parsers.cases + CASES.length,
		failures: [...parsers.failures.slice(0, SHOWN / 2), ...verdicts],
	});
}
