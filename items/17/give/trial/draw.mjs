import { KEY_VAR, SELF } from "./rig.mjs";

export function dice(seed) {
	let a = seed >>> 0;
	const next = () => {
		a = (a + 0x6d_2b_79_f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
	};
	return (n) => Math.floor(next() * n);
}

const COMMANDS = [
	"implement",
	"wayfinder",
	"triage",
	"to-tickets",
	"to-spec",
	"research",
];
const TAILS = [
	"",
	"",
	"",
	" --quick",
	", then report",
	" (the other half)",
	" 'as asked' & \"now\"",
	" é·x",
];
const PLAIN_MODELS = [
	"sonnet",
	"opus",
	"fable",
	"opus[1m]",
	"sonnet[1m]",
	"claude-opus-5-5[1m]",
	"claude-sonnet-5-5",
	"opusplan",
];
const STATES = ["working", "working", "blocked", "done", "failed"];

export const hex = (roll, n) =>
	Array.from({ length: n }, () => roll(16).toString(16)).join("");
export const uuid = (roll) =>
	`${hex(roll, 8)}-${hex(roll, 4)}-4${hex(roll, 3)}-8${hex(roll, 3)}-${hex(roll, 12)}`;
export const pick = (roll, list) => list[roll(list.length)];

export function drawPrompt(roll, issue) {
	const more = roll(4) === 0 ? ` ${issue + 5000}` : "";
	return `/${pick(roll, COMMANDS)} ${issue}${more}${pick(roll, TAILS)}`;
}

export function drawMembers(roll, n, models = PLAIN_MODELS) {
	return Array.from({ length: n }, (_, i) => [
		pick(roll, models),
		drawPrompt(roll, 100 + i * 900 + roll(800)),
	]);
}

export const drawAgents = (roll, n) => [
	{ sessionId: SELF, pid: 1, kind: "interactive", name: "the caller" },
	...Array.from({ length: n }, (_, i) => {
		const sessionId = uuid(roll);
		return {
			id: sessionId.slice(0, 8),
			sessionId,
			pid: 100 + i,
			kind: "background",
			state: pick(roll, STATES),
			name: `${pick(roll, COMMANDS)} ${20_000 + roll(9000)}: ${hex(roll, 6)}`,
		};
	}),
];

export const drawLedger = (roll, n) =>
	Array.from({ length: n }, () => {
		const issue = 30_000 + roll(9000);
		return {
			agoS: 30 + roll(40_000),
			issues: [issue],
			model: pick(roll, PLAIN_MODELS),
			prompt: `/${pick(roll, COMMANDS)} ${issue}`,
			session: uuid(roll),
			jobId: hex(roll, 8),
			seatReason: "own seat",
		};
	});

export const OVERFLOW = {
	env: { WFC_SEAT_KEY: KEY_VAR, WFC_SEAT_REASON: "overflow" },
	state: {
		seats: `~/.claude\n~/.claude api key=${KEY_VAR} grant=200 cycle-day=20\n`,
		secrets: `${KEY_VAR}=sk-stand-in\n`,
	},
};

export function drawMeasured(seed) {
	const roll = dice(seed);
	const quiet = () => ({
		agents: drawAgents(roll, 3),
		ledger: drawLedger(roll, 20),
	});
	const bars = () => ({ session: 5 + roll(70), week: 5 + roll(80) });
	const held = (members) => ({
		agoS: 60 + roll(3000),
		issues: members[0][1].match(/\d+/g).map(Number),
		model: "opus",
		prompt: members[0][1],
		jobId: hex(roll, 8),
	});
	const four = drawMembers(roll, 4);
	const base = quiet();
	return [
		{
			args: drawMembers(roll, 1).flat(),
			state: { ...quiet(), usage: bars() },
			launches: 1,
		},
		{
			args: drawMembers(roll, 2).flat(),
			state: { ...quiet(), cache: { ...bars(), ageS: 5 } },
			launches: 2,
		},
		{
			args: four.flat(),
			state: { ...base, usage: bars(), ledger: [...base.ledger, held(four)] },
			launches: 3,
		},
		{
			args: drawMembers(roll, 3).flat(),
			state: { ...quiet(), burn: "", cache: { ...bars(), ageS: 9 } },
			launches: 3,
		},
		{
			args: drawMembers(roll, 2, ["opus"]).flat(),
			env: OVERFLOW.env,
			state: { ...quiet(), ...OVERFLOW.state },
			launches: 2,
		},
	].map(({ launches, ...spec }) => ({ spec, launches }));
}
