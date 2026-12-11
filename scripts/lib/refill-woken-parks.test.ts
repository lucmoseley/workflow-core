// @vitest-environment node
import { describe, expect, it } from "vitest";
import { IDLE_TRIES } from "./block-act.js";
import { parkedPromptOf } from "./loop-prompts.js";
import {
	type Agents,
	type BlockIo,
	buildAgent,
	buildRecord,
	fakeIo,
	type Launch,
	logs,
	MIN,
	NO_HOLD,
	NOW,
} from "./refill-blocks-fixture.ts";
import { actOnWokenParks } from "./refill-woken-parks.mts";

const HOUR = 60 * MIN;
const PARKED_AT = NOW - 14 * HOUR;

const parkedOnPermission = (over: Partial<Launch> = {}) =>
	buildRecord({
		jobId: "p",
		sessionId: "s-p",
		finishedAt: PARKED_AT + MIN,
		parked: true,
		block: { cause: "PERMISSION", since: PARKED_AT },
		parkStopped: PARKED_AT,
		leftListing: true,
		...over,
	});

const LIVE: Agents = [buildAgent("p", "working")];

function tick(
	launches: Launch[],
	{
		now = NOW,
		agents = LIVE,
		io: over = {},
	}: { now?: number; agents?: Agents; io?: Partial<BlockIo> } = {},
) {
	const typed: string[] = [];
	const { io, calls } = fakeIo({
		jobStateOf: () => ({ state: "working", tempo: "idle" }),
		type: (l, prompt) => {
			typed.push(`${l.jobId} ${prompt}`);
			return null;
		},
		...over,
	});
	const out = actOnWokenParks(launches, "away", {
		agents,
		now,
		io,
		swapHold: NO_HOLD,
	});
	return { out, typed, calls };
}

describe("a PERMISSION-parked session woken by claude attach and left idle (#7707)", () => {
	it("is typed the park's resume prompt once it has sat idle with no turn past the grace", () => {
		const seen = tick([parkedOnPermission()]);
		expect(seen.typed).toEqual([]);
		const [noted] = seen.out;
		const later = tick([noted], { now: NOW + HOUR });
		expect(later.typed).toEqual([`p ${parkedPromptOf("PERMISSION")}`]);
		expect(later.out[0].wokenPark).toMatchObject({
			tries: 1,
			typedAt: NOW + HOUR,
		});
		expect(
			later.calls.some((c) => c.startsWith("comment ") && c.includes("woken")),
		).toBe(true);
	});

	it("is left alone while it is still stopped", () => {
		const { out, typed } = tick([parkedOnPermission()], {
			agents: [buildAgent("p", "done")],
		});
		expect(typed).toEqual([]);
		expect(out[0].wokenPark).toBeUndefined();
	});

	it("is left alone once it took a turn after its park", () => {
		const { out, typed } = tick(
			[parkedOnPermission({ wokenPark: { seenAt: NOW - 10 * MIN, tries: 0 } })],
			{ io: { hasTurnedSince: () => true } },
		);
		expect(typed).toEqual([]);
		expect(out[0].wokenPark).toBeUndefined();
	});

	it("is not typed into while its transcript is unread", () => {
		const { typed } = tick(
			[parkedOnPermission({ wokenPark: { seenAt: NOW - 10 * MIN, tries: 0 } })],
			{ io: { hasTurnedSince: () => null } },
		);
		expect(typed).toEqual([]);
	});

	it("is left to the loop when its own resume woke it in place", () => {
		const { typed } = tick([
			parkedOnPermission({
				wokenPark: { seenAt: NOW - 10 * MIN, tries: 0 },
			}),
			buildRecord({ jobId: "p", launchedAt: NOW - MIN }),
		]);
		expect(typed).toEqual([]);
	});

	it("stops typing after its tries, labelling it parked again once", () => {
		const spent = parkedOnPermission({
			wokenPark: {
				seenAt: NOW - 2 * HOUR,
				tries: IDLE_TRIES,
				typedAt: NOW - HOUR,
			},
		});
		const labelled: (number | undefined)[] = [];
		const relabel = {
			labelParked: (l: Launch) => {
				labelled.push(l.issues[0]);
				return [];
			},
			recordParked: (_: string, ns: number[]) => {
				labelled.push(-ns[0]);
				return null;
			},
		};
		const first = tick([spent], { io: relabel });
		expect(first.typed).toEqual([]);
		expect(labelled).toEqual([42, -42]);
		expect(logs(first.calls)).toHaveLength(1);
		const again = tick(first.out, { now: NOW + HOUR, io: relabel });
		expect(labelled).toEqual([42, -42]);
		expect(logs(again.calls)).toEqual([]);
	});

	it("leaves a park attached to a lockout's hold to that hold", () => {
		const { typed } = tick([
			parkedOnPermission({
				block: {
					cause: "LOCKED_OUT",
					since: PARKED_AT,
					lockout: { refusal: "r", call: null },
				},
				wokenPark: { seenAt: NOW - HOUR, tries: 0 },
			}),
		]);
		expect(typed).toEqual([]);
	});
});

describe("a woken park whose job state is unread (#7707)", () => {
	it("keeps its record rather than starting its tries again", () => {
		const rec = { seenAt: NOW - HOUR, tries: 1, typedAt: NOW - MIN };
		const { out, typed } = tick([parkedOnPermission({ wokenPark: rec })], {
			io: { jobStateOf: () => null },
		});
		expect(typed).toEqual([]);
		expect(out[0].wokenPark).toEqual(rec);
	});
});
