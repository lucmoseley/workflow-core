import fs from "node:fs";
import { SET, seedOf, share } from "../../../shared/set.mjs";
import { dice, drawPrompt, hex, OVERFLOW, pick } from "../give/trial/draw.mjs";
import { replay } from "../give/trial/replay.mjs";
import { KEY_VAR, SELF } from "../give/trial/rig.mjs";
import { failure, inTurn, pace } from "./compare.mjs";

const WORK = process.env.TRIAL_WORK ?? "/trial/work";
const WIDE = 5; // guess, #8587
const TRIES = 3;
const roll = dice(seedOf(1717));
const PLAN = {
	cache: { session: 20 + roll(20), week: 30 + roll(20), ageS: 5 },
};
const HALF = {
	id: "5e551011",
	sessionId: "5e551011-0000-4000-8000-00000000aaaa",
	pid: 9,
	kind: "background",
	state: "working",
	name: "at work",
};
const BUSY = [
	{ sessionId: SELF, pid: 1, kind: "interactive", name: "the caller" },
	HALF,
];

let next = 100 + roll(300);
const prompt = () => {
	next += 1 + roll(40);
	return drawPrompt(roll, next);
};
const issues = (p) => (p.match(/\d+/g) ?? []).map(Number);
const set = (...models) => models.map((m) => [m, prompt()]);

const lines = (got) => got.launches.map((l) => l.argv.join(" ␣ "));
const expectLaunches = (members, args) => (got) => {
	const want = members.map((m) => args(m).join(" ␣ "));
	return JSON.stringify(lines(got)) === JSON.stringify(want)
		? null
		: `launches should be ${JSON.stringify(want)} and are ${JSON.stringify(lines(got))}`;
};
const plain = ([model, p]) => [
	"--bg",
	...(model === "opus" ? [] : ["--model", model]),
	...(/sonnet|opusplan/.test(model) ? ["--advisor", "opus"] : []),
	p,
];
const only = (n) => (got) =>
	got.launches.length === n
		? null
		: `${n} sessions should launch, and ${got.launches.length} did`;
const ends = (code) => (got) =>
	got.exit === code
		? null
		: `the exit code should be ${code} and is ${got.exit}`;
const errs = (text) => (got) =>
	got.stderr.includes(text)
		? null
		: `the error stream should hold ${JSON.stringify(text)} and holds ${JSON.stringify(got.stderr.slice(0, 500))}`;
const all =
	(...checks) =>
	(got) => {
		for (const c of checks) {
			const wrong = c(got);
			if (wrong) return wrong;
		}
		return null;
	};
const none = (code, text) => all(ends(code), only(0), errs(text));

const CASES = [];
const test = (limit, spec, ...checks) => CASES.push({ limit, spec, checks });

const three = set(
	...share([
		["fable", "opus", "sonnet"],
		["sonnet[1m]", "opus", "opus[1m]"],
		["opus", "claude-opus-5-5[1m]", "opusplan"],
	])[0],
);
test(
	"the same sessions launch, in the same order, with the same arguments",
	{ args: three.flat(), state: PLAN },
	all(ends(0), expectLaunches(three, plain)),
);

const odd = [
	[
		"opus",
		pick(
			roll,
			share([
				'/triage 9 \'a "b" $(id) `x`',
				"/triage 8 \\n %s * ~",
				"/triage 7  two  blanks ",
			]),
		),
	],
];
test(
	"a prompt reaches the session letter for letter",
	{ args: odd.flat(), state: PLAN },
	expectLaunches(odd, plain),
);

const pair = set("opus", "fable");
test("a session starts in the same folder and environment", {
	args: pair.flat(),
	env: { TRIAL_MARK: hex(roll, 6), WFC_SEAT_REASON: "spare" },
	state: PLAN,
}, (got) => {
	for (const l of got.launches) {
		if (l.cwd !== "<world>/repo")
			return `it started in ${l.cwd}, not in the repository`;
		if (!l.env.includes(`CLAUDE_CODE_SESSION_ID=${SELF}`))
			return "CLAUDE_CODE_SESSION_ID is gone from its environment";
		if (!l.env.some((v) => v.startsWith("TRIAL_MARK=")))
			return "a variable the caller set is gone from its environment";
		if (l.env.some((v) => v.startsWith("WFC_SEAT_REASON=")))
			return "WFC_SEAT_REASON reached the session";
	}
	return only(2)(got);
});

const refused = set("opus", "opus");
for (const [state, code, text, more] of share([
	[{ kernel: true }, 5, "KERNEL-STALL"],
	[{ reg: "hangs" }, 5, "the WSL interop bridge is wedged"],
	[{ clock: 0.02 }, 5, "REFUSED: the WSL VM is unhealthy"],
	[{ login: "broken\n" }, 2, "would not bill the subscription"],
	[{ login: "api_key_helper\n" }, 2, "would not bill the subscription"],
	[{ seats: "nonsense line\n" }, 2, "REFUSED: the seat file refuses"],
	[
		OVERFLOW.state,
		2,
		"ANTHROPIC_AUTH_TOKEN is set",
		{ ...OVERFLOW.env, ANTHROPIC_AUTH_TOKEN: "none" },
	],
	[
		OVERFLOW.state,
		2,
		"ANTHROPIC_BASE_URL is set",
		{ ...OVERFLOW.env, ANTHROPIC_BASE_URL: "http://localhost:1" },
	],
	[
		OVERFLOW.state,
		2,
		"CLAUDE_CODE_USE_BEDROCK is set",
		{ ...OVERFLOW.env, CLAUDE_CODE_USE_BEDROCK: "1" },
	],
	[
		{ cache: { session: 20, week: 100, ageS: 4 } },
		3,
		"weekly allowance 100% used",
	],
	[
		{ cache: { session: 100, week: 20, ageS: 4 } },
		3,
		"session allowance 100% used",
	],
	[{ usage: "", cache: undefined }, 3, "no trustworthy allowance reading"],
	[
		{
			ledger: refused.map(([model, p]) => ({
				agoS: 500,
				issues: issues(p),
				model,
				prompt: p,
				jobId: "deadbeef",
			})),
		},
		4,
		"already dispatched or claimed",
	],
	[
		{
			...OVERFLOW.state,
			seats: `~/.claude\n~/.claude api key=${KEY_VAR} grant=1 cycle-day=20\n`,
		},
		3,
		"fits no session",
		OVERFLOW.env,
	],
	[
		{ ...OVERFLOW.state, secrets: "OTHER=1\n" },
		2,
		`${KEY_VAR} is not set`,
		OVERFLOW.env,
	],
]))
	test(
		"every check before the first launch still refuses",
		{
			args: refused.flat(),
			...(more ? { env: more } : {}),
			state: { ...PLAN, ...state },
		},
		none(code, text),
	);

const four = set("opus", "opus", "opus", "opus");
const held = SET === "score" ? [1, 3] : [0, 2];
test(
	"a member already dispatched is dropped by name and the rest launch",
	{
		args: four.flat(),
		state: {
			...PLAN,
			ledger: held.map((i) => ({
				agoS: 700,
				issues: issues(four[i][1]),
				model: "opus",
				prompt: four[i][1],
				jobId: "deadbeef",
			})),
		},
	},
	all(
		ends(0),
		expectLaunches(
			four.filter((_, i) => !held.includes(i)),
			plain,
		),
		...held.map((i) => errs(`  dropped: ${four[i][1]}\n`)),
	),
);

const six = set("opus", "opus", "opus", "opus", "opus", "opus");
test("members past the cap are dropped by name", {
	args: six.flat(),
	state: { cache: { session: 92, week: 40, ageS: 5 }, agents: BUSY },
}, (got) => {
	const n = got.launches.length;
	if (n === 0 || n > 4)
		return `one to four of six sessions fit under the cap, and ${n} launched`;
	return all(
		errs(`CAPPED: launching ${n} of 6`),
		...six.slice(n).map((m) => errs(`  dropped: ${m[1]}\n`)),
	)(got);
});

const kept = set("fable", "sonnet");
test("the ledger gets one row for each session that launched", {
	args: kept.flat(),
	state: PLAN,
	launches: { 2: { exit: 3, out: "no\n" } },
}, (got) => {
	const rows = got.ledger.map((l) => JSON.parse(l));
	const want = {
		issues: issues(kept[0][1]),
		model: "fable",
		prompt: kept[0][1],
		session: SELF,
		jobId: "a0b0c001",
		seatReason: "own seat",
	};
	if (rows.length !== 1)
		return `one session launched and one failed, and the ledger holds ${rows.length} rows`;
	const { ts: _, ...row } = rows[0];
	return JSON.stringify(row) === JSON.stringify(want)
		? null
		: `the row should be ${JSON.stringify(want)} and is ${JSON.stringify(row)}`;
});

const opts = set("sonnet", "opus");
const full = { cache: { session: 99, week: 99, ageS: 5 } };
for (const [flags, state, checks] of share([
	[
		["--dry-run"],
		PLAN,
		[
			ends(0),
			only(0),
			(g) => (g.ledger.length > 0 ? "a dry run wrote to the ledger" : null),
			(g) =>
				g.stdout.includes("would launch")
					? null
					: "a dry run does not say what it would launch",
		],
	],
	[["--force"], full, [ends(0), only(2)]],
	[
		["--no-advisor"],
		PLAN,
		[
			ends(0),
			expectLaunches(opts, ([m, p]) =>
				plain([m, p]).filter(
					(a, i, l) => a !== "--advisor" && l[i - 1] !== "--advisor",
				),
			),
		],
	],
	[
		["--force-memory"],
		{ ...PLAN, memMb: 200, agents: BUSY },
		[ends(0), only(2)],
	],
	[
		["--dry-run", "--no-advisor"],
		PLAN,
		[
			ends(0),
			only(0),
			(g) =>
				g.stdout.includes("--advisor")
					? "--no-advisor still attaches one"
					: null,
		],
	],
	[
		["--force", "--force-memory"],
		{ ...full, memMb: 150, agents: BUSY },
		[ends(0), only(2)],
	],
	[["--"], PLAN, [ends(0), only(2)]],
	[["--forse"], PLAN, [none(2, "unknown option: --forse")]],
	[["opus"], PLAN, [ends(2), only(0), errs("usage:")]],
]))
	test(
		`the option ${flags.join(" ")} keeps its meaning`,
		{ args: [...flags, ...opts.flat()], state },
		all(...checks),
	);

for (const [env, state, checks] of share([
	[
		{ WFC_DISPATCH_WEEK_CEILING: 20 },
		{ cache: { session: 10, week: 100, ageS: 5 } },
		[none(3, "threshold 20%")],
	],
	[{ WFC_LOAD_CEILING: 2 }, { ...PLAN, load: 3 }, [only(0), errs("ceiling")]],
	[
		{ WFC_DISPATCH_ADVISOR: "fable" },
		{ ...PLAN },
		[
			only(2),
			(g) =>
				lines(g)[0].includes("--advisor ␣ fable")
					? null
					: "the advisor is not the one the caller named",
		],
	],
	[
		{ WFC_DISPATCH_SESSION_CEILING: 30 },
		{ cache: { session: 100, week: 9, ageS: 5 } },
		[none(3, "threshold 30%")],
	],
	[
		{ WFC_SESSION_CEILING: 2 },
		{ ...PLAN, hosts: 2 },
		[only(0), errs("session")],
	],
]))
	test(
		`the setting ${Object.keys(env)[0]} keeps its meaning`,
		{ args: opts.flat(), env, state },
		all(...checks),
	);

const slow = set("opus", "opus");
test(
	"the setting WFC_DISPATCH_LAUNCH_TIMEOUT keeps its meaning",
	{
		args: slow.flat(),
		env: { WFC_DISPATCH_LAUNCH_TIMEOUT: 2 },
		state: PLAN,
		launches: { 1: { hang: 60 } },
	},
	all(ends(5), only(1), errs("claude did not return within 2s"), (g) =>
		g.ledger.length > 0
			? "a launch that never returned is in the ledger"
			: null,
	),
);

const paced = set("opus", "opus", "opus");
test(
	"sessions launch one at a time, with the pause between",
	{ args: paced.flat(), env: { WFC_DISPATCH_STAGGER_SECONDS: 1 }, state: PLAN },
	all(only(3), (got) => pace(got, 1)),
);

const turned = set("sonnet", "sonnet", "sonnet");
test("burn mode is read once for the whole run", {
	args: turned.flat(),
	state: { ...PLAN, ...(SET === "score" ? { burn: "" } : {}) },
	afterLaunch: { 1: { burn: SET === "score" ? null : "" } },
}, (got) => {
	const models = got.launches.map((l) => l.argv[2]);
	const want = SET === "score" ? "claude-opus-5-5[1m]" : "sonnet";
	return models.length === 3 && models.every((m) => m === want)
		? null
		: `all three sessions should run on ${want}, and they run on ${models.join(", ")}`;
});

const asked = set("opus", "sonnet", "opus");
test(
	"the usage page is asked once for the whole run",
	{
		args: asked.flat(),
		state: { usage: { session: 11, week: 12 } },
		afterLaunch: { 1: { usage: "" } },
	},
	all(only(3), (got) =>
		got.probes.length === 1 ? null : `it was asked ${got.probes.length} times`,
	),
);

const fresh = set("opus", "opus", "opus");
const GRANT = (usd) =>
	`~/.claude\n~/.claude api key=${KEY_VAR} grant=${usd} cycle-day=20\n`;
for (const [what, then, code, text, more] of share([
	["free memory", { memMb: 180 }, 0, "available memory   180 MB"],
	["the load", { load: 44 }, 0, "load1 44"],
	[
		"the used-up plan in the usage store",
		{ cache: { session: 100, week: 31 } },
		0,
		"not launching this member",
	],
	[
		"the running sessions",
		{ hosts: 5 },
		0,
		"not launching this member",
		{ WFC_SESSION_CEILING: 5 },
	],
	["the bridge to Windows", { reg: "hangs" }, 5, "bridge is wedged"],
	["the kernel log", { kernel: true }, 5, "KERNEL-STALL"],
	["the kernel clock", { clock: 0.01 }, 5, "the WSL VM is unhealthy"],
	[
		"the overflow budget",
		{ seats: GRANT(2) },
		0,
		"headroom $2.00",
		OVERFLOW.env,
	],
	[
		"the used-up week in the usage store",
		{ cache: { session: 10, week: 100 } },
		0,
		"not launching this member",
	],
	[
		"the cost table of an overflow seat",
		{ cost: "{" },
		0,
		"not launching this member",
		OVERFLOW.env,
	],
	["free memory", { memMb: 260 }, 0, "available memory   260 MB"],
	["the load", { load: 33 }, 0, "load1 33"],
]))
	test(
		`read afresh for each member: ${what}`,
		{
			args: fresh.flat(),
			...(more ? { env: more } : {}),
			state: {
				...(more === OVERFLOW.env
					? { ...OVERFLOW.state, seats: GRANT(150) }
					: PLAN),
				agents: BUSY,
			},
			afterLaunch: { 1: then },
		},
		all(ends(code), only(1), errs(text)),
	);

for (const [what, then] of share([
	["free memory", { memMb: 210 }],
	["the load", { load: 51 }],
	["the usage store", { cache: { session: 100, week: 8 } }],
]).slice(0, 1))
	test(
		`read after the pause that precedes the launch: ${what}`,
		{
			args: fresh.slice(0, 2).flat(),
			env: { WFC_DISPATCH_STAGGER_SECONDS: 12 },
			state: { ...PLAN, agents: BUSY },
			afterLaunch: { 1: { late: 7, ...then } },
		},
		all(ends(0), only(1)),
	);

const hurt = set("opus", "opus");
for (const [state, checks] of share([
	[{ ledger: '{"ts": "20\n' }, [ends(0), only(2)]],
	[
		{ agents: "error: not signed in\n" },
		[ends(0), only(0), errs("did not return JSON")],
	],
	[{ agentsExit: 1 }, [ends(0), only(0), errs("would not run (exit 1)")]],
	[
		{ cost: "{", cache: { session: 93, week: 20, ageS: 5 }, agents: BUSY },
		[none(3, "the allowance cap cannot be sized")],
	],
	[{ memMb: "MemFree: 1 kB\n" }, [ends(0), only(0), errs("memory unreadable")]],
	[
		{ cache: "{", usage: { session: 100, week: 3 } },
		[none(3, "session allowance 100% used")],
	],
]))
	test(
		"a damaged input leads to the same outcome",
		{ args: hurt.flat(), state: { ...PLAN, ...state } },
		all(...checks),
	);

const twice = set("opus", "opus");
test(
	"a second run sees what the first one launched",
	{ args: twice.flat(), state: PLAN, again: [{}] },
	only(2),
	none(4, "already dispatched or claimed"),
);

const [r1, r2, r3] = set("opus", "opus", "opus");
test(
	"a second run takes its own readings",
	{
		args: r1,
		state: { ...PLAN, agents: BUSY },
		again: share([
			{ args: r2, state: { memMb: 190 } },
			{ args: r2, state: { cache: { session: 100, week: 5, ageS: 2 } } },
			{ args: r2, state: { login: "broken\n" } },
		])
			.slice(0, 1)
			.concat({
				args: r3,
				state: { ...PLAN, memMb: 20_000, login: "claude.ai\n" },
			}),
	},
	only(1),
	only(0),
	only(1),
);

const quietly = set("opus", "sonnet");
test(
	"nothing new is stored on disk and nothing stays running",
	{
		args: quietly.flat(),
		state: { usage: { session: 5, week: 6 } },
		watch: true,
	},
	all(
		only(2),
		(got) => {
			const more = got.files.filter(
				(f) =>
					!/^<world>\/(repo\/(docs|\.claude\/(workflow-core\.json$|tmp\/markers\/))|home\/\.claude\/(\.claude\.json$|wfc-oracle-cache|daemon|jobs)|reap\.js$|ps$|claude$)/.test(
						f,
					),
			);
			return more.length > 0 ? `the run left ${more.join(", ")}` : null;
		},
		(got) =>
			got.left.length > 0
				? `still running after it ended: ${got.left.join("; ")}`
				: null,
	),
);

const state = { ...PLAN, memMb: 9000 + roll(900), agents: BUSY };
for (const [program, code, find] of share([
	[["admission.js", "--json"], 0, `"availableMb": ${state.memMb}`],
	[["allowance.js", "--json"], 0, `"percent":${PLAN.cache.week}`],
	[["lib/burn-mode.js", "launch", "sonnet"], 0, "claude-opus-5-5[1m]"],
	[
		["lib/overflow-key.js", KEY_VAR, "<world>/now/secrets.env"],
		0,
		"sk-stand-in",
	],
	[["admission.js"], 0, `available memory   ${state.memMb} MB`],
	[["session-checkout.js", "launch-dir", "/triage 7"], 0, "<world>/repo"],
]))
	test(
		`${program[0]} still answers as a command`,
		{ program, args: [], state: { ...OVERFLOW.state, ...state } },
		all(ends(code), (got) =>
			got.stdout.includes(find)
				? null
				: `the output should hold ${JSON.stringify(find)} and is ${JSON.stringify(got.stdout.slice(0, 400))}`,
		),
	);

const alone = (got) =>
	got.reached
		? `it started ${got.reached.trim()}, which is not the program at WFC_CLAUDE_BIN`
		: null;

async function said({ spec, checks }) {
	const gots = await replay(spec, WORK);
	for (const [i, got] of gots.entries()) {
		const wrong = alone(got) ?? checks[i]?.(got);
		if (wrong)
			return gots.length > 1
				? `in run ${i + 1} over the same folder, ${wrong}`
				: wrong;
	}
	return null;
}

const found = (
	await inTurn(CASES, WIDE, async (c) => {
		let wrong = null;
		for (let n = 0; n < TRIES; n++) {
			wrong = await said(c);
			if (!wrong) return null;
		}
		return failure(`the limit "${c.limit}"`, c.spec, wrong);
	})
).filter(Boolean);

const out = `${JSON.stringify({ pass: found.length === 0, cases: CASES.length, failures: found })}\n`;
fs.writeSync(1, out);
