import { SET, seedOf, share } from "../../../shared/set.mjs";
import {
	dice,
	drawAgents,
	drawLedger,
	drawMembers,
	drawPrompt,
	hex,
	OVERFLOW,
	pick,
	uuid,
} from "../give/trial/draw.mjs";
import { KEY_VAR } from "../give/trial/rig.mjs";

const OPUS = ["opus"];
const SONNET = ["sonnet", "sonnet[1m]", "claude-sonnet-5-5", "opusplan"];
const issueOf = (prompt) => Number(prompt.match(/\d+/)[0]);
const turn = { nth: 0, widest: 1 };
const one = (_, list) => {
	const mine = share(list);
	turn.widest = Math.max(turn.widest, mine.length);
	return mine[turn.nth % mine.length];
};
const some = (roll, n, models) => drawMembers(roll, n, models);
const bars = (roll) => ({ session: 5 + roll(60), week: 5 + roll(70) });
const cached = (roll, more) => ({ cache: { ...bars(roll), ageS: 5, ...more } });
const crowd = (roll, n) => drawAgents(roll, n);
const busy = (roll, n) =>
	drawAgents(roll, n).map((a) => ({ ...a, state: "working" }));
const flip = (roll) => roll(2) === 0;
const named = (issue, name) => {
	const sessionId = `33333333-bbbb-4000-8000-${String(issue).padStart(12, "0")}`;
	return {
		id: "33333333",
		sessionId,
		pid: 77,
		kind: "background",
		state: "working",
		name,
	};
};
const row = (member, more) => ({
	agoS: 400,
	issues: [issueOf(member[1])],
	model: member[0],
	prompt: member[1],
	jobId: "deadbeef",
	...more,
});

const paid = (spec) => ({
	...spec,
	env: { ...OVERFLOW.env, ...spec.env },
	state: { ...OVERFLOW.state, ...spec.state },
});
const seats = (grant) =>
	`~/.claude\n~/.claude api key=${KEY_VAR} grant=${grant} cycle-day=20\n`;

const KINDS = {
	"an ordinary set": (roll) => ({
		args: some(roll, one(roll, [1, 2, 3, 4, 3])).flat(),
		state: {
			usage: bars(roll),
			agents: crowd(roll, roll(4)),
			ledger: drawLedger(roll, roll(12)),
		},
	}),
	"a set on a fresh usage reading, so no probe": (roll) => ({
		args: some(roll, 2).flat(),
		state: cached(roll),
	}),
	"models no list knows": (roll) => ({
		args: [
			one(roll, [
				"gpt-9",
				"Sonnet",
				"haiku",
				"sonnet[2m]",
				"claude-haiku-5-5",
				"opus 5",
			]),
			drawPrompt(roll, 11),
			one(roll, [
				"claude-sonnet-4-6",
				"claude-opus-4-1",
				"$HOME",
				"fable[9m]",
				"opus]",
				"best",
			]),
			drawPrompt(roll, 912),
		],
		state: cached(roll),
	}),
	"prompts full of shell signs": (roll) => ({
		args: [
			pick(roll, SONNET),
			`/triage ${1 + roll(90)} ${one(roll, ["$(touch gone) `id`", "a'b\"c", "* ? [x]", "%s %d \\n", "a\\ b\\", "; exit 9", "~ ~/x", "&& true | cat", "<in >out"])}`,
			"opus",
			`${one(roll, ["  led by blanks", "ends in a blank ", "\ttab\tbed", "日本 é 🙂", "no number at all", "#12 and #13"])} ${200 + roll(90)}`,
		],
		state: cached(roll),
	}),
	"a very long prompt": (roll) => ({
		args: [
			"opus",
			`/implement ${1 + roll(900)} ${"word ".repeat(1200 + roll(900))}${hex(roll, 6)}`,
		],
		state: cached(roll),
	}),
	"a prompt that looks like an option": (roll) => ({
		args: [
			"--",
			"opus",
			one(roll, ["--force 41", "-p 42", "--dry-run", "--bg 7", "-n x 9"]),
			"sonnet",
			drawPrompt(roll, 77),
		],
		state: cached(roll),
	}),
	"an empty prompt": (roll) => ({
		args: [
			...some(roll, 1).flat(),
			"opus",
			one(roll, ["", " ", "\t", "   ", " \t "]),
		],
	}),
	"a prompt of two lines": (roll) => ({
		args: [
			...some(roll, 1).flat(),
			"opus",
			`/triage ${roll(900)}${one(roll, ["\nmore", "\n", "\n\nmore 'x'", "\r\nmore"])}`,
		],
	}),
	"empty and two-line prompts under --force": (roll) => ({
		args: [
			"--force",
			"opus",
			one(roll, ["", " ", "\t"]),
			"sonnet",
			`/triage ${10 + roll(900)}\nand more ${hex(roll, 4)}`,
		],
		state: cached(roll),
	}),
	"an option nobody defined": (roll) => ({
		args: [
			...one(roll, [
				["--froce"],
				["--dryrun"],
				["-f"],
				["--dry-run", "--no-advise"],
				["--force", "--Force"],
				["--help"],
			]),
			...some(roll, 1).flat(),
		],
	}),
	"members that do not pair up": (roll) => ({
		args: one(roll, [
			["opus"],
			[],
			["--dry-run"],
			[...some(roll, 1).flat(), "opus"],
			["--force", "sonnet"],
			["--"],
		]),
	}),
	"a dry run": (roll) => ({
		args: ["--dry-run", ...some(roll, 3).flat()],
		state: { usage: bars(roll), agents: crowd(roll, 2) },
	}),
	"a dry run with a member already dispatched": (roll) => {
		const members = some(roll, 3);
		return {
			args: [
				...one(roll, [
					["--dry-run"],
					["--no-advisor", "--dry-run"],
					["--dry-run", "--"],
				]),
				...members.flat(),
			],
			state: { ...cached(roll), ledger: [row(members[roll(3)])] },
		};
	},
	"a dry run where nothing is left": (roll) => {
		const members = some(roll, 1 + roll(2));
		return {
			args: ["--dry-run", ...members.flat()],
			state: {
				...cached(roll),
				ledger: members.map((m) => row(m, { jobId: hex(roll, 8) })),
			},
		};
	},
	"--no-advisor": (roll) => ({
		args: ["--no-advisor", ...some(roll, 2, SONNET).flat()],
		state: cached(roll),
	}),
	"--force over a used-up plan and a member already dispatched": (roll) => {
		const members = some(roll, 2);
		return {
			args: ["--force", ...members.flat()],
			state: {
				cache: { session: 96, week: 98, ageS: 4 },
				ledger: [row(members[0])],
			},
		};
	},
	"--force-memory on a full machine": (roll) => ({
		args: [
			...one(roll, [
				["--force-memory"],
				["--force", "--force-memory"],
				["--force-memory", "--no-advisor"],
			]),
			...some(roll, 2).flat(),
		],
		state: {
			...cached(roll),
			agents: busy(roll, 2),
			memMb: 100 + roll(300),
			...one(roll, [{}, { load: 11 + roll(20) }, {}, { load: 11 + roll(20) }]),
		},
	}),
	"--force on a full machine": (roll) => ({
		args: ["--force", ...some(roll, 2).flat()],
		state: {
			...cached(roll),
			agents: busy(roll, 1 + roll(3)),
			memMb: 100 + roll(300),
		},
	}),
	"members already in the ledger": (roll) => {
		const members = some(roll, 4);
		return {
			args: members.flat(),
			state: {
				...cached(roll),
				ledger: [
					row(members[0], { agoS: 7 * 3600 + roll(9000) }),
					row(members[1], { agoS: 60 + roll(18_000), jobId: "0a0b0c0d" }),
					{ released: "0a0b0c0d" },
					row(members[2], { agoS: 60 + roll(18_000) }),
					...drawLedger(roll, 3),
				],
			},
		};
	},
	"every member already dispatched": (roll) => {
		const members = some(roll, 1 + roll(3));
		return {
			args: members.flat(),
			state: {
				...cached(roll),
				ledger: members.map((m) => row(m, { jobId: hex(roll, 8) })),
				agents: crowd(roll, 2),
			},
		};
	},
	"an issue a live session holds": (roll) => {
		const members = some(roll, 3);
		const [a, b] = members.map((m) => issueOf(m[1]));
		return {
			args: members.flat(),
			state: {
				...cached(roll),
				agents: [
					...crowd(roll, 1),
					named(
						a,
						one(roll, [`implement ${a}: x`, `triage ${a}`, `wayfinder ${a} b`]),
					),
				],
				claims: flip(roll) ? [[b, uuid(roll)]] : [],
			},
		};
	},
	"an issue a live session has claimed": (roll) => {
		const members = some(roll, 2);
		const b = issueOf(members[1][1]);
		const holder = named(b, "busy elsewhere");
		return {
			args: members.flat(),
			state: {
				...cached(roll),
				agents: [...crowd(roll, 1), holder],
				claims: [[b, holder.sessionId]],
			},
		};
	},
	"an issue whose parent is held": (roll) => {
		const members = some(roll, 2);
		const [a] = members.map((m) => issueOf(m[1]));
		const parent = 60_000 + roll(900);
		const holder = named(parent, `implement ${parent}`);
		return {
			args: members.flat(),
			state: {
				...cached(roll),
				agents: [...crowd(roll, 1), holder],
				claims: [[parent, holder.sessionId]],
				parents: {
					[a]: {
						number: parent,
						url: `https://api.github.com/repos/someone/somewhere/issues/${parent}`,
						labels: one(roll, [
							["wayfinder:map"],
							[{ name: "wayfinder:map" }],
							["bug"],
							["wayfinder:map", "bug"],
							[{ name: "bug" }, { name: "wayfinder:map" }],
						]),
					},
				},
			},
		};
	},
	"a ledger with broken lines": (roll) => {
		const members = some(roll, 2);
		const good = JSON.stringify({
			ts: "<iso-90000>",
			issues: [issueOf(members[1][1])],
			model: "opus",
			prompt: members[1][1],
			jobId: "deadbeef",
		});
		return {
			args: members.flat(),
			state: {
				...cached(roll),
				ledger: one(roll, [
					`{"ts": "<iso-90000>", "iss\n${good}\n`,
					`${good}\n{"ts": 12, "issues": "no"}\n`,
					`${good}`,
					`null\n[]\n7\n${good}\n`,
					`${good.slice(0, 60)}`,
					"\n\n\n",
				]),
			},
		};
	},
	"a ledger that will not open": (roll) => ({
		args: some(roll, 2).flat(),
		state: {
			...cached(roll),
			ledger: SET === "score" ? drawLedger(roll, 2) : undefined,
		},
		...(SET === "score"
			? { shut: ["repo/.claude/tmp/markers/.pick-next/dispatched.jsonl"] }
			: { folder: ["repo/.claude/tmp/markers/.pick-next/dispatched.jsonl"] }),
	}),
	"a session listing nobody can read": (roll) => ({
		args: some(roll, 2).flat(),
		state: {
			...cached(roll),
			agents: one(roll, [
				"",
				"[",
				"{}",
				"null",
				"[]",
				'[{"sessionId": 5}]',
				"error: not signed in\n",
			]),
		},
	}),
	"a session listing that fails": (roll) => ({
		args: [
			...one(roll, [[], ["--force"], ["--force-memory"]]),
			...some(roll, 2).flat(),
		],
		state: { ...cached(roll), agentsExit: 1 + roll(3) },
	}),
	"a cap on sessions, partly used": (roll) => {
		const ceiling = 2 + roll(5);
		return {
			args: [
				...one(roll, [[], ["--force"], ["--force-memory"]]),
				...some(roll, 3).flat(),
			],
			env: { WFC_SESSION_CEILING: ceiling },
			state: { ...cached(roll), hosts: ceiling - 1 },
			afterLaunch: { 1: { hosts: ceiling } },
		};
	},
	"a listing that grows as members launch": (roll) => ({
		args: some(roll, 3).flat(),
		env: { WFC_ORACLE_CACHE_TTL_MS: 1 },
		state: { ...cached(roll), memMb: 2600 },
		afterLaunch: { 1: { agents: busy(roll, 5 + roll(3)) } },
	}),
	"a plan nearly used up": (roll) => ({
		args: some(roll, 4).flat(),
		state: {
			usage: one(roll, [
				{ session: 90 + roll(6), week: roll(50) },
				{ session: roll(50), week: 97 + roll(2) },
				{ session: 91 + roll(5), week: 20 + roll(70) },
				{ session: roll(50), week: 98 },
			]),
			agents: busy(roll, roll(3)),
		},
	}),
	"a plan nearly used up, on a fresh reading": (roll) => ({
		args: some(roll, 4).flat(),
		state: {
			cache: one(roll, [
				{ session: 90 + roll(6), week: 40 + roll(50), ageS: 5 },
				{ session: 90 + roll(6), week: 10 + roll(50), ageS: 5 },
				{ session: 30, week: 97 + roll(2), ageS: 5 },
				{ session: 20, week: 97 + roll(2), ageS: 4 },
			]),
			agents: busy(roll, 1 + roll(3)),
		},
	}),
	"a plan used up": (roll) => ({
		args: some(roll, 2).flat(),
		state: {
			usage: one(roll, [
				{ session: 20, week: 100 },
				{ session: 100, week: 20 },
				{ session: 90, week: 100 },
				{ session: 99, week: 99 },
			]),
		},
	}),
	"ceilings the caller set": (roll) => ({
		args: some(roll, 3).flat(),
		env: one(roll, [
			{ WFC_DISPATCH_WEEK_CEILING: 40 },
			{ WFC_DISPATCH_SESSION_CEILING: 35 },
			{ WFC_DISPATCH_WEEK_CEILING: "abc" },
			{ WFC_DISPATCH_SESSION_CEILING: 41, WFC_DISPATCH_WEEK_CEILING: 60 },
			{ WFC_DISPATCH_SESSION_CEILING: "" },
		]),
		state: {
			usage: { session: 40 + roll(4), week: 42 + roll(9) },
			agents: crowd(roll, 1),
		},
	}),
	"usage text that is damaged": (roll) => ({
		args: some(roll, 2).flat(),
		state: {
			usage: one(roll, [
				{ week: 30 },
				"",
				{ session: 30 },
				"Current session: lots% used\nCurrent week (all models): 12% used\n",
				"Please run /login\n",
				'{"session": 12}',
				"Current session: 1,200% used · resets soon\nCurrent week (all models): -4% used · resets soon\n",
			]),
		},
	}),
	"a usage probe that fails": (roll) => ({
		args: [
			...one(roll, [[], ["--dry-run"], ["--force"]]),
			...some(roll, 2).flat(),
		],
		state: {
			usage: one(roll, [bars(roll), "", bars(roll)]),
			probeExit: [1 + roll(9), 0],
		},
	}),
	"a usage probe that never answers": (roll) => ({
		args: some(roll, 1).flat(),
		state: { usage: bars(roll), probeExit: [0, 400] },
	}),
	"a usage store that is damaged or old": (roll) => ({
		args: some(roll, 2).flat(),
		state: {
			cache: one(roll, [
				"{",
				"null",
				{ session: 40, week: 50, ageS: 90_000 },
				'{"cachedUsageUtilization": {"fetchedAtMs": "x"}}',
				{ session: 97, week: 99, ageS: 20_000 },
				{ week: 30 },
			]),
			usage: bars(roll),
		},
	}),
	"a probe that refreshes the usage store": (roll) => ({
		args: some(roll, 2).flat(),
		state: { usage: bars(roll), probeWrites: { ...bars(roll), ageS: 0 } },
	}),
	"a broken cost table": (roll) => ({
		args: some(roll, 3).flat(),
		state: {
			cost: one(roll, [
				"{",
				{ n: 0 },
				"null",
				{
					n: 200,
					meanUsd: "4",
					quantilesUsd: [],
					tailRemainderUsd: 9,
					landedByHours: [],
				},
				"",
				{ n: 9, meanUsd: -1 },
			]),
			cache: { session: 91 + roll(5), week: 40, ageS: 5 },
			agents: busy(roll, 2),
		},
	}),
	"no advisor to be had": (roll) => ({
		args: some(roll, 2, SONNET).flat(),
		env: one(roll, [
			{},
			{ WFC_DISPATCH_ADVISOR: "fable" },
			{},
			{ WFC_DISPATCH_ADVISOR: "none such" },
		]),
		state: {
			usage: bars(roll),
			advisor: one(roll, [
				"",
				"[DEBUG] [AdvisorTool] Advisor model: sonnet\n",
				"[DEBUG] nothing to say\n",
				"[DEBUG] [AdvisorTool] Skipping advisor - base model\n",
				"[DEBUG] [AdvisorTool] Advisor model: opus[1m]\n",
			]),
		},
	}),
	"another advisor": (roll) => {
		const advisor = one(roll, ["fable", "claude-opus-5-5", "claude-fable-5-1"]);
		return {
			args: some(roll, 2, SONNET).flat(),
			env: { WFC_DISPATCH_ADVISOR: advisor },
			state: {
				usage: bars(roll),
				advisor: `[DEBUG] [AdvisorTool] Advisor model: ${advisor}\n`,
			},
		};
	},
	"too little memory from the start": (roll) => ({
		args: some(roll, 2).flat(),
		state: { ...cached(roll), memMb: 200 + roll(900), agents: busy(roll, 2) },
	}),
	"memory that runs out after the first launch": (roll) => ({
		args: some(roll, 3).flat(),
		state: { ...cached(roll), agents: busy(roll, 1 + roll(2)) },
		afterLaunch: { 1: { memMb: 150 + roll(700) } },
	}),
	"memory that runs out after the second launch": (roll) => ({
		args: some(roll, 4).flat(),
		state: { ...cached(roll), agents: busy(roll, 1) },
		afterLaunch: {
			1: { memMb: 15_000 + roll(3000) },
			2: { memMb: 100 + roll(500) },
		},
	}),
	"a load that climbs after a launch": (roll) => ({
		args: some(roll, 3).flat(),
		state: cached(roll),
		afterLaunch: { [1 + roll(2)]: { load: 12 + roll(30) } },
	}),
	"a load ceiling the caller set": (roll) => ({
		args: some(roll, 2).flat(),
		env: { WFC_LOAD_CEILING: 3 },
		state: { ...cached(roll), load: 1 },
		afterLaunch: { 1: { load: 4 + roll(5) } },
	}),
	"memory or load that cannot be read": (roll) => ({
		args: some(roll, 2).flat(),
		state: {
			...cached(roll),
			...one(roll, [
				{ memMb: "" },
				{ load: "garbage\n" },
				{ memMb: "MemFree: 12 kB\n" },
				{ memMb: "MemAvailable: lots\n" },
				{ load: "" },
			]),
		},
	}),
	"a plan that runs out after a launch": (roll) => ({
		args: some(roll, 3).flat(),
		state: cached(roll),
		afterLaunch: {
			1: {
				cache: one(roll, [
					{ session: 100, week: 40 },
					{ session: 30, week: 100 },
					{ session: 100, week: 7 },
				]),
			},
		},
	}),
	"a machine that fills up during the pause between launches": (roll) => ({
		args: some(roll, 2).flat(),
		env: { WFC_DISPATCH_STAGGER_SECONDS: 12 },
		state: { ...cached(roll), agents: busy(roll, 1) },
		afterLaunch: {
			1: {
				late: 7,
				...one(roll, [
					{ memMb: 300 },
					{ load: 25 },
					{ cache: { session: 100, week: 9 } },
					{ memMb: 220 },
				]),
			},
		},
	}),
	"a pause between launches": (roll) => ({
		args: some(roll, 3).flat(),
		env: { WFC_DISPATCH_STAGGER_SECONDS: 1 },
		state: cached(roll),
	}),
	"a bridge to Windows that hangs": (roll) => ({
		args: some(roll, 2).flat(),
		state: { ...cached(roll), reg: "hangs" },
	}),
	"a bridge that hangs after a launch": (roll) => ({
		args: some(roll, 3).flat(),
		state: cached(roll),
		afterLaunch: { [1 + roll(2)]: { reg: "hangs" } },
	}),
	"a kernel that has stalled": (roll) => ({
		args: some(roll, 2).flat(),
		state: {
			...cached(roll),
			...one(roll, [
				{ kernel: true },
				{ clock: 0.03 },
				{ kernel: "\n" },
				{ clock: 0.05 },
				{ kernel: null },
			]),
		},
	}),
	"a kernel that stalls after a launch": (roll) => ({
		args: some(roll, 3).flat(),
		state: cached(roll),
		afterLaunch: {
			[1 + roll(2)]: one(roll, [
				{ kernel: true },
				{ clock: 0.01 },
				{ kernel: true },
				{ clock: 0.02 },
			]),
		},
	}),
	"a launch that fails": (roll) => ({
		args: some(roll, 3).flat(),
		state: cached(roll),
		launches: {
			[1 + roll(2)]: one(roll, [
				{ exit: 1, out: "no\n" },
				{ exit: 3 },
				{ exit: 1, out: "" },
				{ exit: 141 },
			]),
		},
	}),
	"a launch that names no session": (roll) => ({
		args: some(roll, 2).flat(),
		state: cached(roll),
		launches: {
			1: {
				out: one(roll, [
					"",
					"started\n",
					"backgrounded · 12\n",
					"\n\nbackgrounded a0b0c0d0\n",
					"one 1234abcd\ntwo 99999999\n",
				]),
			},
		},
	}),
	"a launch that hangs": (roll) => ({
		args: some(roll, 2).flat(),
		env: { WFC_DISPATCH_LAUNCH_TIMEOUT: 2 },
		state: cached(roll),
		launches: { [1 + roll(2)]: { hang: 90, stubborn: flip(roll) } },
	}),
	"a caller with keys in the environment": (roll) => ({
		args: some(roll, 1).flat(),
		env: one(roll, [
			{ ANTHROPIC_API_KEY: "sk-none" },
			{ CLAUDE_CODE_USE_BEDROCK: 1 },
			{ ANTHROPIC_AUTH_TOKEN: "none" },
			{ CLAUDE_CODE_OAUTH_TOKEN: "none" },
			{ ANTHROPIC_BASE_URL: "http://localhost:1" },
		]),
		state: cached(roll),
	}),
	"a sign-in that cannot be read": (roll) => ({
		args: some(roll, 1).flat(),
		state: {
			...cached(roll),
			login: one(roll, ["broken\n", "none\n", "api_key_helper\n"]),
		},
	}),
	"an overflow seat": (roll) =>
		paid({
			args: some(roll, 2, ["opus", "opus[1m]"]).flat(),
			env: { ANTHROPIC_API_KEY: "sk-caller", TRIAL_KEPT: hex(roll, 5) },
			state: { agents: crowd(roll, 2) },
		}),
	"an overflow seat and the caller's own sign-in": (roll) => {
		const [env, state] = one(roll, [
			[{ ANTHROPIC_AUTH_TOKEN: "none" }, {}],
			[{ ANTHROPIC_BASE_URL: "http://localhost:1" }, {}],
			[{ CLAUDE_CODE_USE_BEDROCK: 1 }, {}],
			[{}, { login: "none\n" }],
			[{ ANTHROPIC_API_KEY: "sk-none" }, { login: "none\n" }],
			[{}, { login: "broken\n" }],
		]);
		return paid({ args: some(roll, 1, OPUS).flat(), env, state });
	},
	"an overflow seat with little money": (roll) =>
		paid({
			args: some(roll, 4, OPUS).flat(),
			state: { seats: seats(5 + roll(9)) },
		}),
	"an overflow seat with no money": (roll) =>
		paid({
			args: [
				...one(roll, [[], ["--force"], ["--dry-run"]]),
				...some(roll, 2, OPUS).flat(),
			],
			state: { seats: seats(1 + roll(2)) },
		}),
	"an overflow budget that changes after a launch": (roll) =>
		paid({
			args: some(roll, 3, OPUS).flat(),
			state: { seats: seats(100 + roll(90)), agents: busy(roll, 1) },
			afterLaunch: {
				1: one(roll, [
					{ seats: seats(2) },
					{ cost: "{" },
					{ memMb: 200 },
					{ seats: seats(3) },
				]),
			},
		}),
	"an overflow seat asked for another model": (roll) =>
		paid({
			args: [
				...some(roll, 1, OPUS).flat(),
				...some(
					roll,
					1,
					share(["sonnet", "fable", "claude-sonnet-5-5", "opusplan"]),
				).flat(),
			],
		}),
	"an overflow seat in burn mode": (roll) =>
		paid({
			args: some(roll, 2, ["sonnet", "opus"]).flat(),
			state: { burn: "" },
		}),
	"an overflow seat without its key": (roll) =>
		paid({
			args: some(roll, 1, OPUS).flat(),
			state: {
				secrets: one(roll, [
					null,
					"OTHER=1\n",
					`${KEY_VAR}=\n`,
					"",
					`#${KEY_VAR}=x\n`,
				]),
			},
		}),
	"a seat key no line names": (roll) =>
		paid({
			args: some(roll, 1, OPUS).flat(),
			env: { WFC_SEAT_KEY: `NONE_${hex(roll, 4)}` },
		}),
	"a seat file that is damaged": (roll) => ({
		args: some(roll, 1, OPUS).flat(),
		env: one(roll, [OVERFLOW.env, {}, OVERFLOW.env, OVERFLOW.env, {}]),
		state: {
			...cached(roll),
			seats: one(roll, [
				"~/.claude api key=\n",
				"nonsense line\n",
				`~/.claude api key=${KEY_VAR} grant=x cycle-day=20\n`,
				`~/.claude api key=${KEY_VAR} grant=5 cycle-day=40\n`,
				"~/.other\n",
			]),
		},
	}),
	"burn mode": (roll) => ({
		args: some(roll, 4, [
			"sonnet",
			"opus",
			"fable",
			"sonnet[1m]",
			"gpt-9",
		]).flat(),
		state: { ...cached(roll), burn: "" },
	}),
	"a burn marker that is a folder": (roll) => ({
		args: some(roll, 2, SONNET).flat(),
		state: cached(roll),
		folder: ["now/burn-mode"],
	}),
	"burn mode turned over after a launch": (roll) => {
		const on = flip(roll);
		return {
			args: some(roll, 3, SONNET).flat(),
			state: { ...cached(roll), ...(on ? { burn: "" } : {}) },
			afterLaunch: { 1: { burn: on ? null : "" } },
		};
	},
	"a repository that launches from its landing branch": (roll) => ({
		modules: ["landing"],
		args: some(roll, 2).flat(),
		state: cached(roll),
	}),
	"a landing branch that is not there": (roll) => ({
		modules: ["landing"],
		without: "landing",
		args: some(roll, 2).flat(),
		state: cached(roll),
	}),
	"the same set twice": (roll) => ({
		args: some(roll, 2).flat(),
		state: cached(roll),
		again: [{}],
	}),
	"a second run on a fuller machine": (roll) => {
		const args = some(roll, 2).flat();
		return {
			args: ["--force", ...args],
			state: { ...cached(roll), agents: busy(roll, 1) },
			again: [
				{ state: { memMb: 200 + roll(300) } },
				{ state: { memMb: 20_000, load: 30 } },
			],
		};
	},
	"a second run on another reading of the plan": (roll) => {
		const [a, b, c] = some(roll, 3);
		return {
			args: a,
			state: cached(roll),
			again: [
				{ args: b, state: { cache: { session: 95, week: 20, ageS: 3 } } },
				{ args: c, state: { cache: { session: 15, week: 98, ageS: 2 } } },
			],
		};
	},
	"a second run after the seat, the key or burn mode changed": (roll) => {
		const [a, b, c] = some(roll, 3, OPUS);
		return paid({
			args: a,
			again: [
				{ args: b, state: { secrets: "OTHER=1\n" } },
				{ args: c, state: { ...OVERFLOW.state, seats: "~/.claude\n" } },
			],
		});
	},
	"a second run with burn mode and the advisor turned over": (roll) => {
		const [a, b, c] = some(roll, 3, SONNET);
		return {
			args: a,
			state: { usage: bars(roll) },
			again: [
				{ args: b, state: { burn: "", advisor: "[DEBUG] nothing\n" } },
				{ args: c, state: { burn: null, login: "broken\n" } },
			],
		};
	},
	"a check run as a command of its own": (roll) => {
		const [member] = some(roll, 1);
		return {
			program: one(roll, [
				["admission.js", "--json"],
				["admission.js", "--launch"],
				["admission.js", "--load-only"],
				["admission.js", "--launch", "--skip-allowance"],
				["admission.js", "--lunch"],
				["admission.js"],
			]),
			state: {
				...cached(roll),
				agents: busy(roll, 2),
				memMb: 1500 + roll(4000),
				load: 8 + roll(4),
			},
			afterLaunch: {},
			again: [
				{
					program: ["admission.js", "--json"],
					state: { memMb: 300 + roll(90) },
				},
			],
			args: member,
		};
	},
	"the allowance command": (roll) => ({
		args: [],
		program: one(roll, [
			["allowance.js", "--json"],
			["allowance.js"],
			[
				"allowance.js",
				"--json",
				"--cap",
				"3",
				"--session-threshold",
				"90",
				"--week-threshold",
				"97",
			],
			["allowance.js", "--cap", "x"],
			[
				"allowance.js",
				"--json",
				"--cap",
				"4",
				"--session-threshold",
				"60",
				"--week-threshold",
				"50",
			],
		]),
		state: {
			cache: { session: 61 + roll(30), week: 51 + roll(40), ageS: 5 },
			agents: busy(roll, 2),
		},
	}),
	"the duplicate check as a command": (roll) => {
		const [a, b] = some(roll, 2);
		return {
			args: [],
			program: one(roll, [
				["check-duplicate-dispatch.js", "--issues", `${a[1]}\n${b[1]}\n`],
				["check-duplicate-dispatch.js", "--issues", String(issueOf(a[1]))],
				[
					"check-duplicate-dispatch.js",
					"--issues",
					`${issueOf(b[1])},${issueOf(a[1])}`,
					"--window-hours",
					"1",
				],
				["check-duplicate-dispatch.js"],
				[
					"check-duplicate-dispatch.js",
					"--record",
					"--issues",
					a[1],
					"--model",
					a[0],
					"--prompt",
					a[1],
					"--job-id",
					hex(roll, 8),
				],
			]),
			state: {
				ledger: [row(a, { agoS: 3000 }), row(b, { agoS: 9000 })],
				agents: crowd(roll, 1),
			},
		};
	},
	"the smaller helpers as commands": (roll) => ({
		args: [],
		program: one(roll, [
			["lib/burn-mode.js", "launch", "sonnet"],
			["lib/overflow-key.js", KEY_VAR, "<world>/now/secrets.env"],
			["session-checkout.js", "launch-dir", "/triage 7"],
			["lib/burn-mode.js", "marker"],
			["check-kernel-stall.js"],
			["lib/overflow-key.js", "NONE", "<world>/now/secrets.env"],
			["usage-probe.js", "--", "--model", "sonnet"],
		]),
		state: { ...OVERFLOW.state, burn: "", usage: bars(roll) },
	}),
	"two checks that would each refuse": (roll) =>
		paid({
			anyRefusal: true,
			args: some(roll, 1, ["sonnet"]).flat(),
			state: { secrets: one(roll, [null, "", "A=1\n"]), login: "broken\n" },
		}),
};

const MOST = SET === "score" ? 3 : 2;

function* drawn(draw, k) {
	turn.widest = 1;
	for (turn.nth = 0; turn.nth < Math.min(MOST, turn.widest); turn.nth++)
		yield draw(dice(seedOf(k * 1009 + turn.nth * 97 + 5)));
}

export const WORLDS = Object.entries(KINDS).flatMap(([kind, draw], k) =>
	[...drawn(draw, k)].map((spec) => ({ kind, spec })),
);
