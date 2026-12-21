// @vitest-environment node
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { dropTicketFiler } from "./fix-ticket.js";
import { SHORT_SHA } from "./git.js";
import { redPathAtRest } from "./lander-records.js";
import { noop } from "./noop.js";
import {
	type Batch,
	buildQueueActionLine,
	type Drop,
	type DroppedRef,
	type LanderEvent,
	type Member,
	type MergeOptions,
	type MergeResult,
	type OwningSessionState,
	type Pipeline,
	type Placement,
	type QueueAction,
	type QueueLanderDeps,
	type RuleFailure,
	runQueueLander,
	type StackMerge,
	type TrackerDroppedRef,
	type Unmerged,
	type Verdict,
} from "./queue-lander.js";
import { parseFailingTests } from "./suite-output.js";
import { waitUntil } from "./wait-for.ts";

// guess: a gate opens on another fake run's next step, a tick away, #4556
const GATE_POLL_MS = 1;

const require = createRequire(__filename);
const {
	FilingRefusedError,
}: typeof import("./filing-refused.js") = require("./filing-refused.js");
const {
	PushRefused,
}: typeof import("./network-fault.js") = require("./network-fault.js");

interface Ref {
	sha: string;
	pushedAt: number;
	onMain?: boolean;
	conflicts?: string[];
	refused?: string;
	refusedOnto?: string;
}

interface Remote {
	main: string;
	refs: Map<string, Ref>;
	dropped: Map<string, string>;
	placed: Map<string, string>;
}

const placeOf = (p: Placement) =>
	p.kind === "batch" ? `batch-${p.slot}` : `iso-${p.k}`;

const buildRemoteOf = (
	main: string,
	refs: Record<string, Ref> = {},
	dropped: Record<string, string> = {},
): Remote => ({
	main,
	refs: new Map(Object.entries(refs)),
	dropped: new Map(Object.entries(dropped)),
	placed: new Map(),
});

const buildFreshDisk = () => ({
	green: new Set<string>(),
	greenAt: new Map<string, number>(),
	verdicts: new Map<string, Verdict>(),
	verdictAt: new Map<string, number>(),
	refused: new Map<string, string>(),
	pipeline: null as Pipeline | null,
	torn: false,
	recordCalls: [] as ("write" | "quarantine")[],
	drops: [] as Drop[],
	log: [] as string[],
	tickets: new Map<number, "open" | "closed">(),
	filed: [] as { drop: Drop; held: readonly DroppedRef[] }[],
	updated: [] as {
		ticket: number;
		sha: string;
		held: readonly DroppedRef[];
	}[],
	refreshed: [] as {
		ticket: number;
		sha: string;
		held: readonly DroppedRef[];
	}[],
	closed: [] as { ticket: number; main: string }[],
	closedBy: [] as { ticket: number; ref: string; sha: string; how: string }[],
	reopened: [] as { ticket: number; left: string }[],
	citedClosed: [] as { ticket: number | null; main: string | null }[],
	titled: new Map<string, number>(),
	landedAt: [] as { name: string; at: number }[],
	baseRed: [] as string[],
});
type Disk = ReturnType<typeof buildFreshDisk>;

const mergeSha = (onto: string, members: readonly Member[]) =>
	`merge(${onto};${members.map((m) => m.sha).join(",")})`;

interface Options {
	verdict?: (
		sha: string,
		remote: Remote,
		files: readonly string[],
		nth: number,
	) => Verdict;
	requiresRun?: boolean;
	parallel?: boolean;
	onAsk?: (sha: string, remote: Remote) => void;
	gate?: (key: string, events: readonly string[]) => boolean;
	merge?: (
		onto: string,
		members: readonly Member[],
		fresh?: boolean,
		started?: (sha: string) => void,
	) => MergeResult;
	fault?: (call: string) => Error | undefined;
	beforeDelete?: (branch: string, remote: Remote) => void;
	beforePush?: (sha: string, remote: Remote) => void;
	refuse?: (sha: string) => string | undefined;
	ruleFailures?: (sha: string) => readonly RuleFailure[] | null;
	waitsAdvanceClock?: boolean;
	fileFault?: () => Error | undefined;
	runs?: readonly { at: string; sha: string }[];
	unlisted?: (sha: string) => number;
	quarantineFault?: () => Error | undefined;
	findFault?: () => Error | undefined;
	closeFault?: () => Error | undefined;
	citedFault?: () => Error | undefined;
	reopenFault?: () => Error | undefined;
	owningSessionState?: (name: string) => OwningSessionState;
	onMain?: readonly string[];
	twinned?: readonly string[];
	twinAsks?: string[];
	carried?: Readonly<Record<string, string>>;
	codeDiffs?: Readonly<Record<string, string>>;
	claimed?: readonly number[] | ((ticket: number) => boolean);
	landerCode?: readonly string[];
	acquired?: boolean;
	now?: number;
	mainMoved?: (sha: string) => boolean;
	trackerDropped?: readonly TrackerDroppedRef[];
}

function stackFailure(
	remote: Remote,
	onto: string,
	m: Member,
	earlier: readonly Member[],
): Unmerged | null {
	const r = remote.refs.get(m.name);
	if (r?.refused) return { kind: "refused", name: m.name, reason: r.refused };
	if (r?.refusedOnto && onto.includes(r.refusedOnto))
		return { kind: "refused", name: m.name, reason: `refused onto ${onto}` };
	if (
		r?.conflicts?.some((c) => c === "main" || earlier.some((x) => x.name === c))
	)
		return { kind: "conflict", name: m.name, files: [`${m.name}.txt`] };
	return null;
}

const fakeMerge = (
	remote: Remote,
	onto: string,
	members: readonly Member[],
	fresh = false,
): MergeResult => fakeStack(remote, onto, members, { fresh }).result;

function fakeStack(
	remote: Remote,
	onto: string,
	members: readonly Member[],
	{ fresh = false, defer }: MergeOptions,
): StackMerge {
	const stacked: Member[] = [];
	const deferred: Member[] = [];
	let first: { member: Member; failed: Unmerged; alone: MergeResult } | null =
		null;
	for (const m of members) {
		const failed = stackFailure(remote, onto, m, stacked);
		if (failed === null) {
			stacked.push(m);
			continue;
		}
		const alone: MergeResult | null = defer?.names.includes(m.name)
			? (stackFailure(remote, defer.onto, m, []) ?? {
					kind: "merged",
					sha: mergeSha(defer.onto, [m]),
				})
			: null;
		if (alone === null || alone.kind !== "merged")
			return { result: failed, deferred: deferred.map((x) => x.name), alone };
		first ??= { member: m, failed, alone };
		deferred.push(m);
	}
	if (first !== null && stacked.length === 0)
		return {
			result: first.failed,
			deferred: deferred.filter((x) => x !== first.member).map((x) => x.name),
			alone: first.alone,
		};
	const [lone] = stacked;
	const isLone =
		!fresh &&
		members.length === 1 &&
		lone !== undefined &&
		remote.refs.get(lone.name)?.onMain === true;
	return {
		result: {
			kind: "merged",
			sha: isLone ? lone.sha : mergeSha(onto, stacked),
		},
		deferred: deferred.map((x) => x.name),
		alone: null,
	};
}

async function land(remote: Remote, disk: Disk, o: Options = {}) {
	const actions: QueueAction[] = [];
	const asked: string[] = [];
	const placements: string[] = [];
	let inFlight = 0;
	let peak = 0;
	const said: string[] = [];
	const beats: (string | null | undefined)[] = [];
	const pushed: string[] = [];
	const events: string[] = [];
	const depths: number[] = [];
	const call = (name: string) => {
		const err = o.fault?.(name);
		if (err) throw err;
	};
	const runs = (o.runs ?? []).map((r) => ({ ...r, done: false, unlisted: 0 }));
	const fire = (at: string, sha: string) => {
		events.push(`run ${sha} at ${at}`);
		runs.push({ at, sha, done: false, unlisted: o.unlisted?.(sha) ?? 0 });
	};
	const finish = (sha: string) => {
		for (const r of runs) if (r.sha === sha) r.done = true;
	};
	const tracker = [...(o.trackerDropped ?? [])];
	let waited = 0;
	const deps: QueueLanderDeps = {
		git: {
			refs: () => {
				call("refs");
				return {
					main: remote.main,
					queue: [...remote.refs].map(([name, r]) => ({
						name,
						sha: r.sha,
						pushedAt: r.pushedAt,
					})),
					dropped: [...remote.dropped].map(([ref, sha]) => ({ ref, sha })),
					trackerDropped: [...tracker],
				};
			},
			mergeMembers: (onto, members, { fresh, started, defer } = {}) => {
				call("mergeMembers");
				const merged = o.merge?.(onto, members, fresh, started);
				return merged
					? { result: merged, deferred: [], alone: null }
					: fakeStack(remote, onto, members, { fresh, defer });
			},
			pushMain: (sha, leases) => {
				call("pushMain");
				o.beforePush?.(sha, remote);
				const names = leases.flatMap((l) =>
					remote.refs.get(l.name)?.sha === l.sha ? [] : [l.name],
				);
				if (names.length > 0) return { kind: "lease-lost", names };
				pushed.push(sha);
				events.push(`main ${sha}`);
				const line = o.refuse?.(sha);
				if (line) return { kind: "refused", line };
				remote.main = sha;
				return { kind: "pushed" };
			},
			ruleFailures: (sha) => o.ruleFailures?.(sha) ?? null,
			deleteRef: (branch, sha, on) => {
				call("deleteRef");
				o.beforeDelete?.(branch, remote);
				if (on !== undefined && on !== "origin") {
					const at = tracker.findIndex(
						(r) => r.ref === branch && r.sha === sha && r.remote === on,
					);
					if (at === -1) return "gone";
					tracker.splice(at, 1);
					return "deleted";
				}
				const [kind, name = ""] = branch.split(/\/(.*)/);
				const held =
					kind === "dropped"
						? remote.dropped.get(branch)
						: remote.refs.get(name)?.sha;
				if (held === undefined) return "gone";
				if (held !== sha) return "moved";
				if (kind === "dropped") remote.dropped.delete(branch);
				else remote.refs.delete(name);
				return "deleted";
			},
			isAncestor: (sha, of) => sha === of || (o.onMain ?? []).includes(sha),
			hasLanderCode: (sha) => (o.landerCode ?? []).includes(sha),
			carriageOf: (sha, of) => {
				o.twinAsks?.push(`${sha}@${of}`);
				if ((o.twinned ?? []).includes(sha)) return "twinned";
				return o.carried?.[`${sha}@${of}`] ?? null;
			},
			codeDiffId: (sha) => o.codeDiffs?.[sha] ?? null,
			createRef: (branch, sha) => {
				call("createRef");
				const held = remote.dropped.get(branch);
				if (held !== undefined && held !== sha)
					throw new Error(`${branch} holds ${held}`);
				remote.dropped.set(branch, sha);
			},
		},
		tester: {
			requiresRun: o.requiresRun ?? true,
			...(o.parallel === undefined ? {} : { parallel: o.parallel }),
			start: (place, sha) => {
				call("start");
				events.push(`start ${sha} at ${placeOf(place)}`);
				fire(placeOf(place), sha);
			},
			verdict: async (place, sha, files = []) => {
				call(`ask ${place.kind}`);
				const at = placeOf(place);
				const ask = files.length > 0 ? `${sha}:${files.join(",")}` : sha;
				asked.push(ask);
				placements.push(`${at} ${ask}`);
				remote.placed.set(at, sha);
				if (
					files.length === 0 &&
					!runs.some((r) => r.at === at && r.sha === sha)
				)
					fire(at, sha);
				events.push(`ask ${ask}`);
				o.onAsk?.(sha, remote);
				const nth = asked.filter((a) => a === ask).length;
				peak = Math.max(peak, ++inFlight);
				await Promise.resolve();
				const gate = o.gate;
				if (gate)
					await waitUntil(`the gate on ${ask}`, () => gate(ask, events), {
						intervalMs: GATE_POLL_MS,
					});
				inFlight--;
				events.push(`verdict ${ask}`);
				if (files.length === 0) finish(sha);
				return (
					o.verdict?.(sha, remote, files, nth) ?? { kind: "green", run: 1 }
				);
			},
			cancel: (place, keep) => {
				const at = placeOf(place);
				const listed: string[] = [];
				for (const r of runs) {
					if (r.at !== at) continue;
					if (r.unlisted > 0) {
						r.unlisted--;
						continue;
					}
					listed.push(r.sha);
					if (r.done || r.sha === keep) continue;
					r.done = true;
					events.push(`cancel ${r.sha} at ${at}`);
				}
				return listed;
			},
		},
		ledger: {
			has: (sha) => disk.green.has(sha),
			greenAt: (sha) => disk.greenAt.get(sha) ?? null,
			add: (sha) => {
				disk.green.add(sha);
			},
			remove: (sha) => {
				disk.green.delete(sha);
			},
		},
		verdicts: {
			get: (sha, files, pass = 1) => {
				const key = verdictKey(sha, files, pass);
				const verdict = disk.verdicts.get(key);
				return verdict ? { verdict, at: disk.verdictAt.get(key) ?? NOW } : null;
			},
			add: (sha, files, v, pass = 1) => {
				const key = verdictKey(sha, files, pass);
				disk.verdicts.set(key, v);
				disk.verdictAt.set(key, o.now ?? NOW);
			},
		},
		refused: {
			refusalOf: (sha) => disk.refused.get(sha) ?? null,
			add: (sha, reason) => {
				disk.refused.set(sha, reason);
			},
		},
		record: {
			read: () => {
				if (disk.torn) return { kind: "torn" as const };
				return disk.pipeline
					? { kind: "read" as const, value: disk.pipeline }
					: { kind: "absent" as const };
			},
			write: (p) => {
				disk.recordCalls.push("write");
				disk.torn = false;
				disk.pipeline = p;
				if (depths.at(-1) !== p.depth) depths.push(p.depth);
			},
			quarantine: () => {
				disk.recordCalls.push("quarantine");
				const err = o.quarantineFault?.();
				if (err) throw err;
				disk.torn = false;
				return TORN_ASIDE;
			},
		},
		drops: {
			read: () => disk.drops,
			write: (drops) => {
				disk.drops = [...drops];
			},
		},
		tracker: {
			fileDropTicket: (d, held) => {
				const err = o.fileFault?.();
				if (err) throw err;
				const open = disk.titled.get(d.name);
				if (open !== undefined && disk.tickets.get(open) === "open") {
					disk.updated.push({ ticket: open, sha: d.sha, held });
					return { number: open, line: `fix ticket updated: #${open}` };
				}
				disk.filed.push({ drop: d, held });
				const n = 100 + disk.tickets.size;
				disk.tickets.set(n, "open");
				disk.titled.set(d.name, n);
				return { number: n, line: `Filed #${n}: https://x/${n}` };
			},
			findDropTicket: (name) => {
				const err = o.findFault?.();
				if (err) throw err;
				const n = disk.titled.get(name);
				return n !== undefined && disk.tickets.get(n) === "open" ? n : null;
			},
			refreshDropTicket: (ticket, d, held) => {
				disk.refreshed.push({ ticket, sha: d.sha, held });
			},
			closeDropTicket: (ticket, _d, by) => {
				const err = o.closeFault?.();
				if (err) throw err;
				if (disk.tickets.get(ticket) === "closed") return;
				disk.tickets.set(ticket, "closed");
				disk.closed.push({ ticket, main: by.sha });
				disk.closedBy.push({ ticket, ...by });
			},
			closeCitedTickets: (ticket, _d, landed, { isClaimed, say }) => {
				const err = o.citedFault?.();
				if (err) throw err;
				disk.citedClosed.push({ ticket, main: landed?.sha ?? null });
				if (ticket !== null && !isClaimed(ticket + 1))
					say(`closed #${ticket + 1} again`);
			},
			reopenDropTicket: (ticket, _d, left) => {
				const err = o.reopenFault?.();
				if (err) throw err;
				if (disk.tickets.get(ticket) === "open") return;
				disk.tickets.set(ticket, "open");
				disk.reopened.push({ ticket, left: left.ref });
			},
			fileBaseRed: (sha, files) => {
				disk.baseRed.push(`${sha} ${files.join(",")}`);
				return { line: "base-red issue: filed #90", n: 90 };
			},
			stateOf: (n) => {
				const state = disk.tickets.get(n);
				if (!state) throw new Error(`no issue #${n}`);
				return state;
			},
		},
		logQueue: (event: LanderEvent, m) => {
			disk.log.push(`${event} ${m.name}@${m.sha}`);
			if (event === "land")
				disk.landedAt.push({ name: m.name, at: o.now ?? NOW });
		},
		landings: () => disk.landedAt,
		owningSessionStateOf: (name) => o.owningSessionState?.(name) ?? "stopped",
		isClaimed: (ticket) =>
			typeof o.claimed === "function"
				? o.claimed(ticket)
				: (o.claimed ?? []).includes(ticket),
		lock: { acquire: () => o.acquired ?? true, release: noop },
		beat: (batch) => beats.push(batch),
		wait: async (ms) => {
			if (o.waitsAdvanceClock) waited += ms;
		},
		log: (a) => {
			events.push(`act ${a.kind}`);
			if (actions.push(a) > MAX_ACTIONS)
				throw new Error(`runaway: ${kinds(actions.slice(-6)).join(", ")}`);
		},
		say: (line) => said.push(line),
		now: () => (o.now ?? NOW) + waited,
		...(o.mainMoved && { mainMoved: o.mainMoved }),
	};
	const end = await runQueueLander(deps);
	return {
		end,
		actions,
		asked,
		beats,
		placements,
		said,
		peak,
		pushed,
		events,
		depths,
		tracker,
		waited,
	};
}

function bodyOf(drop: Drop, held: readonly DroppedRef[]) {
	let body = "";
	dropTicketFiler({
		subjectsOf: () => ["Tidy"],
		openUnits: () => [],
		openTitled: () => [],
		refresh: noop,
		comment: noop,
		hasComment: () => false,
		bodyOf: () => "",
		close: noop,
		fileIssue: (_args, input) => {
			body = input;
			return { status: 0, stdout: "Filed #9: https://x/9\n", stderr: "" };
		},
		stateOf: () => "open",
		reopen: noop,
		linkBlocker: () => null,
		readOpenBlocked: () => [],
		readOpenBlockers: () => [],
	}).fileDropTicket(drop, held);
	return body;
}

const seed = (disk: Disk, b: Omit<Batch, "slot">) => {
	const batch = { slot: 0, ...b };
	disk.pipeline = ["merging", "testing", "landed"].includes(b.phase)
		? {
				line: [batch],
				search: null,
				depth: 2,
				owedAhead: [],
				deferredFirst: [],
			}
		: { line: [], search: batch, depth: 1, owedAhead: [], deferredFirst: [] };
};

const seedRequeued = (disk: Disk, members: readonly Member[]) =>
	seed(disk, {
		...redPathAtRest(),
		members: [...members],
		deferred: [],
		dropped: [],
		onto: "m0",
		integration: mergeSha("m0", members),
		phase: "requeued",
		ahead: members.map((m) => m.name),
	});

const batchIn = (disk: Disk) =>
	disk.pipeline?.search ?? disk.pipeline?.line[0] ?? null;

const isoPlaced = (remote: Remote) =>
	[...remote.placed].filter(([at]) => at.startsWith("iso-"));

const verdictKey = (sha: string, files: readonly string[], pass: number) =>
	`${sha} ${files.join(",")}${pass === 1 ? "" : ` #${pass}`}`;

const kinds = (actions: QueueAction[]) => actions.map((a) => a.kind);

const Y = "scripts/y.test.ts";
const Z = "scripts/z.test.ts";

const redWhere =
	(rules: readonly (readonly [readonly string[], string])[]) =>
	(sha: string, _: Remote, files: readonly string[]): Verdict => {
		const failing = rules
			.filter(([held]) => held.every((n) => sha.includes(`${n}1`)))
			.map(([, file]) => file)
			.filter((f) => files.length === 0 || files.includes(f));
		return failing.length > 0
			? { kind: "red", files: failing }
			: { kind: "green", run: 1 };
	};
// guess, #4556
const MAX_ACTIONS = 400;
const taken = (actions: QueueAction[]) =>
	actions.flatMap((a) =>
		a.kind === "take-batch"
			? [a.batch.members.map((m) => `${m.name}@${m.sha}`)]
			: [],
	);
const NO_QUEUE = { kind: "exit", reason: "no queue ref waits" };
const NOW = Date.parse("2026-11-06T12:00:00Z");

const TESTERS: [string, boolean][] = [
	["requires a CI run", true],
	["takes any green", false],
];
const TORN_ASIDE =
	"/markers/.queue-lander-batch.json.torn-2026-11-06T12:00:00.000Z";
const DAY = 24 * 60 * 60 * 1000;
const OPEN = { state: "open", decidedAt: NOW } as const;
const TICKETED = { state: "ticketed", decidedAt: NOW } as const;

describe("the green path", () => {
	it("ledgers a batch green after its in-job retry with the files it cleared, and logs one line for the batch (#4558)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1, onMain: true },
		});
		const disk = buildFreshDisk();
		const cleared = ["scripts/x.test.ts", "scripts/y.test.ts"];

		const { end, said } = await land(remote, disk, {
			verdict: () => ({ kind: "green", run: 42, cleared }),
		});

		expect(end).toEqual(NO_QUEUE);
		expect(remote.main).toBe("a1");
		expect(disk.verdicts.get(verdictKey("a1", [], 1))).toEqual({
			kind: "green",
			run: 42,
			cleared,
		});
		expect(said.filter((l) => l.startsWith("flake "))).toEqual([
			"flake a1 run 42: green after its retry cleared scripts/x.test.ts, scripts/y.test.ts",
		]);
	});

	it("deletes a waiting ref main already holds rather than taking it, logging no second landing (#7257)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();

		const { end, actions } = await land(remote, disk, { onMain: ["a1"] });

		expect(end).toEqual(NO_QUEUE);
		expect(actions[0]).toEqual({
			kind: "delete-landed-ref",
			name: "a",
			sha: "a1",
		});
		expect(taken(actions)).toEqual([["b@b1"]]);
		expect(disk.log).toEqual(["take b@b1", "land b@b1"]);
		expect(remote.main).toBe("merge(m0;b1)");
	});

	it("takes a ref touching the lander's own code alone onto main before the batch pushed ahead of it (#7134)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
			own: { sha: "o1", pushedAt: 3 },
		});
		const disk = buildFreshDisk();

		const { actions, pushed } = await land(remote, disk, {
			landerCode: ["o1"],
		});

		expect(taken(actions)).toEqual([["own@o1"], ["a@a1", "b@b1"]]);
		expect(pushed).toEqual(["merge(m0;o1)", "merge(merge(m0;o1);a1,b1)"]);
	});

	it("fills no batch behind one in flight while a lander-code ref waits, then takes it alone onto main (#7134)", async () => {
		const remote = buildRemoteOf("m0", { a: { sha: "a1", pushedAt: 1 } });
		const disk = buildFreshDisk();
		const A = "merge(m0;a1)";

		const { actions, pushed } = await land(remote, disk, {
			parallel: true,
			landerCode: ["o1"],
			onAsk: (sha, r) => {
				if (sha !== A) return;
				r.refs.set("b", { sha: "b1", pushedAt: 2 });
				r.refs.set("own", { sha: "o1", pushedAt: 3 });
			},
		});

		expect(taken(actions)).toEqual([["a@a1"], ["own@o1"], ["b@b1"]]);
		expect(pushed).toEqual([A, `merge(${A};o1)`, `merge(merge(${A};o1);b1)`]);
	});

	it("fills no batch behind one in flight that deferred a lander-code member, then takes it alone onto main, as behind a lander-code ref that waits (#7153)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			own: { sha: "o1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();
		const A = "merge(m0;a1)";
		let polls = 0;
		seed(disk, {
			...redPathAtRest(),
			members: [
				{ name: "a", sha: "a1", pushedAt: 1 },
				{ name: "own", sha: "o1", pushedAt: 2 },
			],
			deferred: ["own"],
			dropped: [],
			onto: "m0",
			integration: A,
			phase: "testing",
		});

		const { actions, pushed } = await land(remote, disk, {
			parallel: true,
			landerCode: ["o1"],
			onAsk: (sha, r) => {
				if (sha === A) r.refs.set("b", { sha: "b1", pushedAt: 3 });
			},
			gate: (key, events) =>
				key !== A || events.includes(`ask merge(${A};b1)`) || ++polls > 50,
		});

		expect(taken(actions)).toEqual([["own@o1"], ["b@b1"]]);
		expect(pushed).toEqual([A, `merge(${A};o1)`, `merge(merge(${A};o1);b1)`]);
	});

	it("fills no batch behind the line while a search holds a lander-code ref, as behind a lander-code ref that waits (#7153)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			own: { sha: "o1", pushedAt: 2 },
			b: { sha: "b1", pushedAt: 3 },
		});
		const disk = buildFreshDisk();
		const A = "merge(m0;a1)";
		let polls = 0;
		disk.pipeline = {
			line: [
				{
					...redPathAtRest(),
					slot: 0,
					members: [{ name: "a", sha: "a1", pushedAt: 1 }],
					deferred: [],
					dropped: [],
					onto: "m0",
					integration: A,
					phase: "testing" as const,
				},
			],
			search: {
				...redPathAtRest(),
				slot: 1,
				members: [{ name: "own", sha: "o1", pushedAt: 2 }],
				deferred: [],
				dropped: [],
				onto: "m0",
				integration: "merge(m0;o1)",
				phase: "testing" as const,
			},
			depth: 2,
			owedAhead: [],
			deferredFirst: [],
		};

		const { actions } = await land(remote, disk, {
			parallel: true,
			landerCode: ["o1"],
			gate: (_key, events) =>
				events.includes(`ask merge(${A};b1)`) || ++polls > 50,
		});

		expect(
			actions.filter((a) => a.kind === "take-batch" && a.batch.onto === A),
		).toEqual([]);
	});

	it("fills no batch behind a lone lander-code ref in flight, so its landing relaunches before old code takes another (#7134)", async () => {
		const remote = buildRemoteOf("m0", { own: { sha: "o1", pushedAt: 1 } });
		const L = "merge(m0;o1)";
		let polls = 0;

		const { end, actions } = await land(remote, buildFreshDisk(), {
			parallel: true,
			landerCode: ["o1"],
			onAsk: (sha, r) => {
				if (sha === L) r.refs.set("b", { sha: "b1", pushedAt: 2 });
			},
			gate: (key, events) =>
				key !== L || events.includes(`ask merge(${L};b1)`) || ++polls > 50,
			mainMoved: (sha) => sha === L,
		});

		expect(end).toEqual({
			kind: "exit",
			reason:
				"main changed this lander's own code; a fresh run takes the queue",
			relaunch: L,
		});
		expect(taken(actions)).toEqual([["own@o1"]]);
		expect(remote.refs.has("b")).toBe(true);
	});

	it("lands a lone ref as the integration commit its merge names, and deletes it", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1, onMain: true },
		});
		const disk = buildFreshDisk();

		const { end, actions } = await land(remote, disk);

		expect(end).toEqual(NO_QUEUE);
		expect(kinds(actions)).toEqual([
			"take-batch",
			"merge-members",
			"test-sha",
			"fast-forward-main",
			"delete-landed-ref",
			"exit",
		]);
		expect(remote.main).toBe("a1");
		expect(remote.refs.size).toBe(0);
		expect(disk.green.has("a1")).toBe(true);
	});

	it("takes every waiting ref, merges them in push order with the name breaking a tie, and lands the integration commit", async () => {
		const remote = buildRemoteOf("m0", {
			b: { sha: "b1", pushedAt: 2 },
			c: { sha: "c1", pushedAt: 1 },
			a: { sha: "a1", pushedAt: 1, onMain: true },
		});
		const disk = buildFreshDisk();

		const { end, actions } = await land(remote, disk);

		expect(end).toEqual(NO_QUEUE);
		expect(taken(actions)).toEqual([["a@a1", "c@c1", "b@b1"]]);
		const integration = "merge(m0;a1,c1,b1)";
		expect(actions).toContainEqual({ kind: "test-sha", sha: integration });
		expect(remote.main).toBe(integration);
		expect(disk.green.has(integration)).toBe(true);
		expect(remote.refs.size).toBe(0);
	});

	it("merges a batch again onto main where main moved under it since its merge", async () => {
		const remote = buildRemoteOf("m1", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();
		const members = [
			{ name: "a", sha: "a1", pushedAt: 1 },
			{ name: "b", sha: "b1", pushedAt: 2 },
		];
		seed(disk, {
			...redPathAtRest(),
			members,
			deferred: [],
			dropped: [],
			onto: "m0",
			integration: mergeSha("m0", members),
			phase: "testing",
		});

		const { actions } = await land(remote, disk);

		expect(actions[0]).toEqual({
			kind: "merge-members",
			onto: "m1",
			members,
			fresh: false,
			main: "m1",
		});
		expect(remote.main).toBe(mergeSha("m1", members));
	});

	it('retakes a member pushed again since its batch\'s merge before merging that batch onto a moved main, though its old tip is green, paired with "merges a batch again onto main where main moved under it since its merge" (#7129)', async () => {
		const remote = buildRemoteOf("m1", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b2", pushedAt: 2 },
		});
		const disk = buildFreshDisk();
		const members = [
			{ name: "a", sha: "a1", pushedAt: 1 },
			{ name: "b", sha: "b1", pushedAt: 2 },
		];
		const integration = mergeSha("m0", members);
		seed(disk, {
			...redPathAtRest(),
			members,
			deferred: [],
			dropped: [],
			onto: "m0",
			integration,
			phase: "testing",
		});

		disk.green.add(integration);

		const { actions } = await land(remote, disk);

		expect(actions[0]).toMatchObject({ kind: "retake-member", was: "b1" });
		expect(remote.main).toBe(
			mergeSha("m1", [members[0], { name: "b", sha: "b2", pushedAt: 2 }]),
		);
	});
});

describe("a batch's run started before its gate pass (#4573)", () => {
	const members = [
		{ name: "a", sha: "a1", pushedAt: 1 },
		{ name: "b", sha: "b1", pushedAt: 2 },
	];
	const merges = mergeSha("m0", members);
	const remote = () =>
		buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});

	it("tests the merges the run started on where the gates pass them as merged, cancelling nothing", async () => {
		const { events, asked, placements } = await land(
			remote(),
			buildFreshDisk(),
			{
				merge: (onto, ms, _fresh, started) => {
					started?.(mergeSha(onto, ms));
					return { kind: "merged", sha: mergeSha(onto, ms) };
				},
			},
		);

		expect(events.indexOf(`start ${merges} at batch-0`)).toBeLessThan(
			events.indexOf(`ask ${merges}`),
		);
		expect(events.filter((e) => e.startsWith("run"))).toEqual([
			`run ${merges} at batch-0`,
		]);
		expect(events.some((e) => e.startsWith("cancel"))).toBe(false);
		expect(placements).toEqual([`batch-0 ${merges}`]);
		expect(asked).toEqual([merges]);
	});

	it("cancels the run where the gates commit edits, and tests the edited sha", async () => {
		const edited = `${merges}+fixes`;
		const remoteNow = remote();
		const { events, asked, placements } = await land(
			remoteNow,
			buildFreshDisk(),
			{
				merge: (onto, ms, _fresh, started) => {
					started?.(mergeSha(onto, ms));
					return { kind: "merged", sha: `${mergeSha(onto, ms)}+fixes` };
				},
			},
		);

		expect(events).toContain(`cancel ${merges} at batch-0`);
		expect(placements).toEqual([`batch-0 ${edited}`]);
		expect(asked).toEqual([edited]);
		expect(remoteNow.main).toBe(edited);
	});

	it("leaves the start to test-sha's ask where the early one fails, cancelling nothing", async () => {
		let starts = 0;
		const { events, asked, said, placements } = await land(
			remote(),
			buildFreshDisk(),
			{
				merge: (onto, ms, _fresh, started) => {
					started?.(mergeSha(onto, ms));
					return { kind: "merged", sha: mergeSha(onto, ms) };
				},
				fault: (name) =>
					name === "start" && starts++ === 0
						? new Error("network down")
						: undefined,
			},
		);

		expect(
			said.some((l) => l.includes("not started before its gate pass")),
		).toBe(true);
		expect(events.some((e) => e.startsWith("cancel"))).toBe(false);
		expect(placements).toEqual([`batch-0 ${merges}`]);
		expect(asked).toEqual([merges]);
	});

	it("cancels the run where the gates refuse, and still drops the member they refuse", async () => {
		const remoteNow = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2, refused: "rule:size-line refused it" },
		});
		const disk = buildFreshDisk();
		const { events } = await land(remoteNow, disk, {
			merge: (onto, ms, fresh, started) => {
				if (ms.length > 1) started?.(mergeSha(onto, ms));
				return fakeMerge(remoteNow, onto, ms, fresh);
			},
		});

		expect(events).toContain(`cancel ${merges} at batch-0`);
		expect(disk.drops.map((d) => d.name)).toEqual(["b"]);
		expect(remoteNow.main).toBe(mergeSha("m0", [members[0] as Member]));
	});

	it("cancels at the next merge on the slot a run unlisted when the gates refused, saying it found none then (#4576)", async () => {
		const remoteNow = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2, refused: "rule:size-line refused it" },
		});
		const { events, said } = await land(remoteNow, buildFreshDisk(), {
			merge: (onto, ms, fresh, started) => {
				started?.(mergeSha(onto, ms));
				return fakeMerge(remoteNow, onto, ms, fresh);
			},
			unlisted: (sha) => (sha === merges ? 2 : 0),
		});

		const alone = mergeSha("m0", [members[0] as Member]);
		expect(said).toEqual([
			`no run at ${merges.slice(0, SHORT_SHA)} listed on lander/batch-0 to cancel; the next merge there, if any, cancels one listed later`,
			"Filed #100: https://x/100",
		]);
		expect(events.indexOf(`cancel ${merges} at batch-0`)).toBeGreaterThan(
			events.indexOf(`start ${alone} at batch-0`),
		);
		expect(events.some((e) => e.startsWith(`cancel ${alone}`))).toBe(false);
		expect(remoteNow.main).toBe(alone);
	});

	it("cancels on a restart's merge a run a crash left unrecorded, keeping the one it tests (#4576)", async () => {
		const { events, asked } = await land(remote(), buildFreshDisk(), {
			merge: (onto, ms, _fresh, started) => {
				started?.(mergeSha(onto, ms));
				return { kind: "merged", sha: mergeSha(onto, ms) };
			},
			runs: [{ at: "batch-0", sha: "orphan" }],
		});

		expect(events).toContain("cancel orphan at batch-0");
		expect(events.some((e) => e.startsWith(`cancel ${merges}`))).toBe(false);
		expect(asked).toEqual([merges]);
	});
});

describe("a push during a run", () => {
	it("joins the next batch: the moved ref is kept and retaken at its new sha with the ref pushed meanwhile", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();
		let pushed = false;

		const { end, actions } = await land(remote, disk, {
			verdict: (_, r) => {
				if (!pushed) {
					pushed = true;
					r.refs.set("a", { sha: "a2", pushedAt: 3 });
					r.refs.set("c", { sha: "c1", pushedAt: 4 });
				}
				return { kind: "green", run: 1 };
			},
		});

		expect(end).toEqual(NO_QUEUE);
		expect(taken(actions)).toEqual([
			["a@a1", "b@b1"],
			["a@a2", "c@c1"],
		]);
		const deleted = actions.flatMap((a) =>
			a.kind === "delete-landed-ref" ? [`${a.name}@${a.sha}`] : [],
		);
		expect(deleted).toEqual(["b@b1", "a@a2", "c@c1"]);
		expect(remote.main).toBe("merge(merge(m0;a1,b1);a2,c1)");
	});

	it("keeps a ref that moves between the listing and its compare-and-delete, and lands it next", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1, onMain: true },
		});
		const disk = buildFreshDisk();
		let moved = false;

		const { end, actions } = await land(remote, disk, {
			beforeDelete: (_, r) => {
				if (moved) return;
				moved = true;
				r.refs.set("a", { sha: "a2", pushedAt: 2 });
			},
		});

		expect(end).toEqual(NO_QUEUE);
		expect(taken(actions)).toEqual([["a@a1"], ["a@a2"]]);
		expect(remote.main).toBe("merge(a1;a2)");
		expect(remote.refs.size).toBe(0);
	});
});

describe("a landing that changes the lander's own code (#4521)", () => {
	it("settles its batch, then ends for a fresh run before taking the ref pushed meanwhile", async () => {
		const remote = buildRemoteOf("m0", { a: { sha: "a1", pushedAt: 1 } });
		const moved: string[] = [];

		const { end, actions } = await land(remote, buildFreshDisk(), {
			verdict: (_, r) => {
				r.refs.set("b", { sha: "b1", pushedAt: 2 });
				return { kind: "green", run: 1 };
			},
			mainMoved: (sha) => {
				moved.push(sha);
				return true;
			},
		});

		expect(end).toEqual({
			kind: "exit",
			reason:
				"main changed this lander's own code; a fresh run takes the queue",
			relaunch: "merge(m0;a1)",
		});
		expect(moved).toEqual(["merge(m0;a1)"]);
		expect(taken(actions)).toEqual([["a@a1"]]);
		expect(kinds(actions)).toContain("delete-landed-ref");
		expect(remote.refs.has("b")).toBe(true);
	});

	it("takes the next batch where the move changed none of its code", async () => {
		const remote = buildRemoteOf("m0", { a: { sha: "a1", pushedAt: 1 } });
		let pushed = false;

		const { end, actions } = await land(remote, buildFreshDisk(), {
			verdict: (_, r) => {
				if (!pushed) r.refs.set("b", { sha: "b1", pushedAt: 2 });
				pushed = true;
				return { kind: "green", run: 1 };
			},
			mainMoved: () => false,
		});

		expect(end).toEqual(NO_QUEUE);
		expect(taken(actions)).toEqual([["a@a1"], ["b@b1"]]);
	});
});

describe("verdicts", () => {
	it("never lands on an unknown verdict, keeping the batch for the next run to ask again", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1, onMain: true },
		});
		const disk = buildFreshDisk();

		const { end } = await land(remote, disk, {
			verdict: () => ({ kind: "unknown", reason: "no run at the sha" }),
		});

		expect(end).toEqual({
			kind: "exit",
			reason: "no verdict at a1: no run at the sha",
		});
		expect(remote.main).toBe("m0");
		expect(remote.refs.get("a")?.sha).toBe("a1");
		expect(disk.green.size).toBe(0);
		const again = await land(remote, disk);
		expect(again.asked).toEqual(["a1"]);
		expect(remote.main).toBe("a1");
	});

	const retakes = (actions: readonly QueueAction[]) =>
		actions.flatMap((a) =>
			a.kind === "retake-member" ? [buildQueueActionLine(a)] : [],
		);

	it("retakes a member whose ref moved behind a batch that reached no verdict, cancelling its run at the old tip and never asking it again (#5825)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();
		const verdict = (sha: string): Verdict =>
			sha.includes("a1")
				? { kind: "unknown", reason: "no run at the sha" }
				: { kind: "green", run: 1, cleared: [] };

		const first = await land(remote, disk, { verdict });
		expect(first.end.reason).toMatch(/^no verdict at /);
		const old = batchIn(disk)?.integration ?? "";
		expect(batchIn(disk)?.phase).toBe("testing");

		remote.refs.set("a", { sha: "a2", pushedAt: 3 });
		const { end, actions, asked, events } = await land(remote, disk, {
			verdict,
			runs: [{ at: "batch-0", sha: old }],
		});

		expect(retakes(actions)).toEqual([
			"retake-member queue/a@a2: moved past its snapshot a1 before its batch reached a verdict",
		]);
		expect(asked).not.toContain(old);
		expect(events).toContain(`cancel ${old} at batch-0`);
		expect(end).toEqual(NO_QUEUE);
		expect(remote.main).toContain("a2");
		expect(remote.main).not.toContain("a1");
		expect(remote.refs.size).toBe(0);
	});

	it("keeps asking a batch that reached no verdict while no member's ref moved", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();
		const o: Options = {
			verdict: () => ({ kind: "unknown", reason: "no run at the sha" }),
		};

		await land(remote, disk, o);
		const again = await land(remote, disk, o);

		expect(retakes(again.actions)).toEqual([]);
		expect(again.end.reason).toMatch(/^no verdict at /);
		expect(again.asked).toHaveLength(1);
	});

	it("waits on a batch whose test is pending when a member's ref moves, and lands the tip it tested", async () => {
		const remote = buildRemoteOf("m0", { a: { sha: "a1", pushedAt: 1 } });
		const disk = buildFreshDisk();
		const A = "merge(m0;a1)";

		const { actions, pushed } = await land(remote, disk, {
			parallel: true,
			onAsk: (sha, r) => {
				if (sha === A) r.refs.set("a", { sha: "a2", pushedAt: 2 });
			},
		});

		expect(retakes(actions)).toEqual([]);
		expect(pushed[0]).toBe(A);
	});

	it("isolates a batch whose ledgered verdict is red though a member's ref moved, retaking nothing", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();
		const A = "merge(m0;a1,b1)";

		const { actions } = await land(remote, disk, {
			onAsk: (sha, r) => {
				if (sha === A) r.refs.set("a", { sha: "a2", pushedAt: 3 });
			},
			verdict: (sha, _, files) =>
				sha === A && files.length === 0
					? { kind: "red", files: ["scripts/x.test.ts"] }
					: { kind: "green", run: 1, cleared: [] },
		});

		expect(retakes(actions)).toEqual([]);
		expect(actions.map((a) => a.kind)).toContain("detach");
	});

	it("retakes a follower's moved member once its own integration has no verdict, leaving the head as it was", async () => {
		const remote = buildRemoteOf("m0", { a: { sha: "a1", pushedAt: 1 } });
		const disk = buildFreshDisk();
		const A = "merge(m0;a1)";
		const B1 = `merge(${A};b1)`;
		const B2 = `merge(${A};b2)`;

		const { actions, pushed } = await land(remote, disk, {
			parallel: true,
			onAsk: (sha, r) => {
				if (sha === A) r.refs.set("b", { sha: "b1", pushedAt: 2 });
				if (sha === B1) r.refs.set("b", { sha: "b2", pushedAt: 3 });
			},
			gate: (key, ev) => key !== A || ev.includes(`verdict ${B2}`),
			verdict: (sha) =>
				sha === B1
					? { kind: "unknown", reason: "no run at the sha" }
					: { kind: "green", run: 1, cleared: [] },
		});

		expect(retakes(actions)).toEqual([
			"retake-member queue/b@b2: moved past its snapshot b1 before its batch reached a verdict",
		]);
		expect(pushed).toEqual([A, B2]);
	});

	it("never lands a green naming no CI run where main takes only a sha a run passed", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1, onMain: true },
		});

		const { end } = await land(remote, buildFreshDisk(), {
			verdict: () => ({ kind: "green" }),
		});

		expect(end).toEqual({
			kind: "exit",
			reason: "no verdict at a1: its green read no CI run",
		});
		expect(remote.main).toBe("m0");
	});

	it("lands a green reached before a restart without asking the tester again", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1, onMain: true },
		});
		const disk = buildFreshDisk();

		const first = await land(remote, disk, {
			fault: (c) =>
				c === "refs" && disk.verdicts.size > 0
					? new Error("killed")
					: undefined,
		});
		expect(first.end).toEqual({
			kind: "exit",
			reason: "stopped on an error: killed",
		});
		expect(remote.main).toBe("m0");

		const second = await land(remote, disk, {
			verdict: () => ({ kind: "unknown", reason: "asked again" }),
		});

		expect(second.asked).toEqual([]);
		expect(second.end).toEqual(NO_QUEUE);
		expect(remote.main).toBe("a1");
	});

	it("goes on from a red reached before a restart without testing the whole suite again", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1, onMain: true },
		});
		const disk = buildFreshDisk();
		const red = await land(remote, disk, {
			verdict: (_, __, files) =>
				files.length === 0
					? { kind: "red", files: ["scripts/x.test.ts"] }
					: { kind: "unknown", reason: "no run" },
		});

		const second = await land(remote, disk);

		expect(red.end).toEqual({
			kind: "exit",
			reason: "no verdict at a1: no run",
		});
		expect(remote.main).toBe("a1");
		expect(second.asked).toEqual(["a1:scripts/x.test.ts"]);
	});
});

describe("faults", () => {
	const blip = () =>
		Object.assign(new Error("push failed"), {
			stderr: "fatal: unable to access: Could not resolve host: github.com",
		});

	it("retries a transient fault with the batch kept, testing it once", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1, onMain: true },
		});
		let pushes = 0;

		const { end, actions, asked } = await land(remote, buildFreshDisk(), {
			fault: (c) => (c === "pushMain" && ++pushes <= 2 ? blip() : undefined),
		});

		expect(end).toEqual(NO_QUEUE);
		expect(asked).toEqual(["a1"]);
		expect(kinds(actions).filter((k) => k === "take-batch")).toHaveLength(1);
		expect(remote.main).toBe("a1");
	});

	it("retries a no verdict its tester marks transient with the batch kept, and lands the green that follows", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1, onMain: true },
		});
		let shut = 2;

		const { end, actions, asked, said } = await land(remote, buildFreshDisk(), {
			verdict: () =>
				shut-- > 0
					? {
							kind: "unknown",
							reason: "no suite slot by the ceiling",
							transient: true,
						}
					: { kind: "green", run: 1 },
		});

		expect(end).toEqual(NO_QUEUE);
		expect(asked).toEqual(["a1", "a1", "a1"]);
		expect(kinds(actions).filter((k) => k === "take-batch")).toHaveLength(1);
		expect(remote.main).toBe("a1");
		expect(said.filter((l) => / retry \d of \d, /.test(l))).toEqual(
			[1, 2].map(
				(n) =>
					`${new Date(NOW).toISOString()} retry ${n} of 4, the verdict at a1, after: no verdict at a1: no suite slot by the ceiling`,
			),
		);
	});

	it("exits naming a transient no verdict that outlasts the tries, ledgering none", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1, onMain: true },
		});
		const disk = buildFreshDisk();

		const { end } = await land(remote, disk, {
			verdict: () => ({
				kind: "unknown",
				reason: "no suite slot by the ceiling",
				transient: true,
			}),
		});

		expect(end).toEqual({
			kind: "exit",
			reason:
				"stopped on an error: no verdict at a1: no suite slot by the ceiling",
		});
		expect(disk.verdicts.size).toBe(0);
		expect(remote.main).toBe("m0");
	});

	it("retries a spawn fault in a merge, and exits naming a fault that outlasts the tries", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();

		const { end, said } = await land(remote, disk, {
			fault: (c) =>
				c === "mergeMembers"
					? Object.assign(new Error("spawnSync git EAGAIN"), { code: "EAGAIN" })
					: undefined,
		});

		expect(end).toEqual({
			kind: "exit",
			reason: "stopped on an error: spawnSync git EAGAIN",
		});
		expect(remote.main).toBe("m0");
		expect(batchIn(disk)?.phase).toBe("merging");
		expect(said.filter((l) => / retry \d of \d, /.test(l))).toEqual(
			[1, 2, 3, 4].map(
				(n) =>
					`${new Date(NOW).toISOString()} retry ${n} of 4, merge-members onto m0: queue/a, queue/b, after: spawnSync git EAGAIN`,
			),
		);
	});

	it("drops the member whose gates ran past their limit and lands the rest, retrying nothing (#5308)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		const reason = "its gates ran past their 600 s limit and were ended";

		const { end, actions, said } = await land(remote, buildFreshDisk(), {
			merge: (onto, members, fresh) =>
				members.some((m) => m.name === "a")
					? { kind: "refused", name: "a", reason }
					: fakeMerge(remote, onto, members, fresh),
		});

		expect(end).toEqual(NO_QUEUE);
		expect(dropsOf(actions)).toMatchObject([
			{ name: "a", cause: { kind: "refused", reason } },
		]);
		expect(remote.main).toBe("merge(m0;b1)");
		expect(said.filter((l) => / retry /.test(l))).toEqual([]);
	});

	it("leaves out a member whose queue ref is withdrawn before a retry merges again, merging the rest (#5308)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		let merges = 0;

		const { end, actions } = await land(remote, buildFreshDisk(), {
			fault: (c) => {
				if (c !== "mergeMembers" || ++merges > 1) return;
				remote.refs.delete("b");
				return Object.assign(new Error("spawnSync git EAGAIN"), {
					code: "EAGAIN",
				});
			},
		});

		expect(end).toEqual(NO_QUEUE);
		expect(
			actions.flatMap((a) =>
				a.kind === "merge-members" || a.kind === "leave-withdrawn"
					? [buildQueueActionLine(a)]
					: [],
			),
		).toEqual([
			"merge-members onto m0: queue/a, queue/b",
			"leave-withdrawn queue/b@b1: its queue ref is gone from the remote",
			"merge-members onto m0: queue/a",
		]);
	});

	it("merges a batch under test again without a member withdrawn meanwhile, so main never takes it (#5316)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});

		const { end, actions, pushed, asked } = await land(
			remote,
			buildFreshDisk(),
			{
				onAsk: (sha, r) => {
					if (sha.includes("b1")) r.refs.delete("b");
				},
			},
		);

		expect(end).toEqual(NO_QUEUE);
		expect(asked[0]).toContain("b1");
		expect(
			actions.flatMap((a) =>
				a.kind === "merge-members" || a.kind === "leave-withdrawn"
					? [buildQueueActionLine(a)]
					: [],
			),
		).toEqual([
			"merge-members onto m0: queue/a, queue/b",
			"leave-withdrawn queue/b@b1: its queue ref is gone from the remote",
			"merge-members onto m0: queue/a",
		]);
		expect(pushed.filter((sha) => sha.includes("b1"))).toEqual([]);
		expect(remote.main).toBe("merge(m0;a1)");
	});

	it("batches a search's members again without one withdrawn during its rerun, so main never takes it (#5316)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});

		const { end, actions, pushed } = await land(remote, buildFreshDisk(), {
			verdict: (sha, r, files) => {
				if (!sha.includes("b1")) return { kind: "green", run: 1 };
				if (files.length === 0)
					return { kind: "red", files: ["scripts/x.test.ts"], run: 1 };
				r.refs.delete("b");
				return { kind: "green", run: 2 };
			},
		});

		expect(end).toEqual(NO_QUEUE);
		expect(
			actions.flatMap((a) =>
				a.kind === "rebatch-passers" ? [buildQueueActionLine(a)] : [],
			),
		).toEqual([
			"rebatch-passers queue/a, leaving out queue/b: its queue ref is gone from the remote",
		]);
		expect(pushed.filter((sha) => sha.includes("b1"))).toEqual([]);
		expect(remote.main).toBe("merge(m0;a1)");
	});

	it("retries a push GitHub refused on its own internal fault, landing on the try that follows (#4497)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1, onMain: true },
		});
		let pushes = 0;

		const { end } = await land(remote, buildFreshDisk(), {
			fault: (c) =>
				c === "pushMain" && ++pushes === 1
					? Object.assign(new Error("push"), {
							stderr:
								" ! [remote rejected] a1 -> main (fatal error in commit_refs_rules)",
						})
					: undefined,
		});

		expect(end).toEqual(NO_QUEUE);
		expect(remote.main).toBe("a1");
	});

	it("exits at once on a fault no retry outlasts, as a refused push to main", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1, onMain: true },
		});
		let pushes = 0;

		const { end } = await land(remote, buildFreshDisk(), {
			fault: (c) =>
				c === "pushMain" && ++pushes === 1
					? Object.assign(new Error("push"), {
							stderr:
								" ! [remote rejected] a1 -> main (protected branch hook declined)",
						})
					: undefined,
		});

		expect(end).toEqual({
			kind: "exit",
			reason:
				"stopped on an error:  ! [remote rejected] a1 -> main (protected branch hook declined)",
		});
		expect(pushes).toBe(1);
	});

	it("exits at once on a PushRefused whose stderr quotes a network fault, never retrying it (#4513)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1, onMain: true },
		});
		let pushes = 0;

		const { end } = await land(remote, buildFreshDisk(), {
			fault: (c) =>
				c === "pushMain" && ++pushes === 1
					? new PushRefused("push", {
							cause: Object.assign(new Error("push"), {
								status: 1,
								stderr:
									"test said: Connection reset\nerror: failed to push some refs",
							}),
						})
					: undefined,
		});

		expect(end).toEqual({
			kind: "exit",
			reason: "stopped on an error: error: failed to push some refs",
		});
		expect(pushes).toBe(1);
	});
});

const dropsOf = (actions: QueueAction[]) =>
	actions.flatMap((a) => (a.kind === "drop-member" ? [a.drop] : []));

describe("drop and defer", () => {
	it("drops a member conflicting with main without merging it alone again, files its fix ticket, and lands the rest", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1, conflicts: ["main"] },
			b: { sha: "b1", pushedAt: 2, onMain: true },
		});
		const disk = buildFreshDisk();

		const { end, actions, said } = await land(remote, disk);

		expect(end).toEqual(NO_QUEUE);
		const drop = {
			name: "a",
			sha: "a1",
			ref: "dropped/a",
			onto: "m0",
			cause: { kind: "conflict", name: "a", files: ["a.txt"] },
			at: NOW,
			ticket: null,
			...OPEN,
		};
		expect(kinds(actions)).toEqual([
			"take-batch",
			"merge-members",
			"drop-member",
			"file-fix-ticket",
			"merge-members",
			"test-sha",
			"fast-forward-main",
			"delete-landed-ref",
			"exit",
		]);
		expect(dropsOf(actions)).toEqual([drop]);
		expect(disk.filed.map((f) => f.drop)).toEqual([drop]);
		expect(said).toEqual(["Filed #100: https://x/100"]);
		expect(disk.drops).toEqual([{ ...drop, ticket: 100, state: "ticketed" }]);
		expect(remote.dropped).toEqual(new Map([["dropped/a", "a1"]]));
		expect(remote.refs.size).toBe(0);
		expect(remote.main).toBe("b1");
		expect(disk.log).toEqual([
			"take a@a1",
			"take b@b1",
			"drop a@a1",
			"land b@b1",
		]);
	});

	it("drops a later member that does not merge onto main alone either, as one a commit gate refuses, from its stack pass's merge alone (#7080)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2, refused: "rule:size-line refused it" },
			c: { sha: "c1", pushedAt: 3 },
		});
		const disk = buildFreshDisk();

		const { end, actions } = await land(remote, disk);

		expect(end).toEqual(NO_QUEUE);
		expect(kinds(actions)).not.toContain("merge-alone");
		expect(dropsOf(actions)).toEqual([
			{
				name: "b",
				sha: "b1",
				ref: "dropped/b",
				onto: "m0",
				cause: {
					kind: "refused",
					name: "b",
					reason: "rule:size-line refused it",
				},
				at: NOW,
				ticket: null,
				...OPEN,
			},
		]);
		expect(remote.main).toBe("merge(m0;a1,c1)");
		expect(remote.refs.size).toBe(0);
	});

	it("defers in one merge pass every member conflicting only with an earlier one: the later members land in its batch, and the deferred in the next (#7080)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2, conflicts: ["a"] },
			c: { sha: "c1", pushedAt: 3 },
			d: { sha: "d1", pushedAt: 4, conflicts: ["a"] },
		});
		const disk = buildFreshDisk();

		const { end, actions, said } = await land(remote, disk);

		expect(end).toEqual(NO_QUEUE);
		expect(
			actions.flatMap((a) =>
				a.kind === "merge-members"
					? [[a.onto, a.members.map((m) => m.name)]]
					: [],
			),
		).toEqual([
			["m0", ["a", "b", "c", "d"]],
			["merge(m0;a1,c1)", ["b", "d"]],
		]);
		expect(kinds(actions)).not.toContain("merge-alone");
		expect(said).toEqual([
			"queue/b deferred: it does not merge on the stack onto m0, and merges alone onto m0",
			"queue/d deferred: it does not merge on the stack onto m0, and merges alone onto m0",
		]);
		expect(dropsOf(actions)).toEqual([]);
		expect(taken(actions)).toEqual([
			["a@a1", "b@b1", "c@c1", "d@d1"],
			["b@b1", "d@d1"],
		]);
		expect(remote.main).toBe("merge(merge(m0;a1,c1);b1,d1)");
		expect(remote.refs.size).toBe(0);
		expect(disk.filed).toEqual([]);
		expect(disk.log).toEqual([
			"take a@a1",
			"take b@b1",
			"take c@c1",
			"take d@d1",
			"land a@a1",
			"land c@c1",
			"take b@b1",
			"take d@d1",
			"land b@b1",
			"land d@d1",
		]);
	});

	describe("a member a stack conflict deferred stacks ahead of the peer it lost to in its next take (#8359)", () => {
		const stacked = (actions: QueueAction[]) =>
			actions.flatMap((a) =>
				a.kind === "merge-members" ? [a.members.map((m) => m.name)] : [],
			);

		it("takes the deferred member first once both re-push, deferring the earlier-pushed peer instead", async () => {
			const remote = buildRemoteOf("m0", {
				p: { sha: "p1", pushedAt: 1, conflicts: ["m"] },
				m: { sha: "m1", pushedAt: 2, conflicts: ["p"] },
			});
			const disk = buildFreshDisk();
			const owedAtAsk: (readonly string[] | undefined)[] = [];

			const { end, actions, said } = await land(remote, disk, {
				onAsk: (sha, r) => {
					owedAtAsk.push(disk.pipeline?.deferredFirst);
					if (sha !== "merge(m0;p1)") return;
					r.refs.set("p", { sha: "p2", pushedAt: 1, conflicts: ["m"] });
					r.refs.set("m", { sha: "m2", pushedAt: 2, conflicts: ["p"] });
				},
			});

			expect(end).toEqual(NO_QUEUE);
			expect(owedAtAsk[0]).toEqual(["m"]);
			expect(stacked(actions).slice(0, 2)).toEqual([
				["p", "m"],
				["m", "p"],
			]);
			expect(
				said.flatMap((l) => l.match(/^queue\/(\w) deferred:/)?.[1] ?? []),
			).toEqual(["m", "p"]);
			expect(disk.log.filter((l) => l.startsWith("take")).slice(0, 4)).toEqual([
				"take p@p1",
				"take m@m1",
				"take m@m2",
				"take p@p2",
			]);
			expect(remote.main).toBe("merge(merge(merge(m0;p1);m2);p2)");
			expect(disk.pipeline?.deferredFirst).toEqual([]);
		});

		it("stacks an owed member first in a fresh lander run reading the persisted record, its ref at a sha other than the one deferred", async () => {
			const remote = buildRemoteOf("m0", {
				p: { sha: "p2", pushedAt: 1, conflicts: ["m"] },
				m: { sha: "m2", pushedAt: 2, conflicts: ["p"] },
			});
			const disk = buildFreshDisk();
			disk.pipeline = {
				line: [],
				search: null,
				depth: 2,
				owedAhead: [],
				deferredFirst: ["m"],
			};

			const { end, actions, said } = await land(remote, disk);

			expect(end).toEqual(NO_QUEUE);
			expect(taken(actions)[0]).toEqual(["m@m2", "p@p2"]);
			expect(said).toEqual([
				"queue/p deferred: it does not merge on the stack onto m0, and merges alone onto m0",
			]);
			expect(remote.main).toBe("merge(merge(m0;m2);p2)");
		});

		it("sorts two owed members by push order between themselves, both ahead of one not owed", async () => {
			const remote = buildRemoteOf("m0", {
				p: { sha: "p1", pushedAt: 1 },
				m: { sha: "m1", pushedAt: 2 },
				n: { sha: "n1", pushedAt: 3 },
			});
			const disk = buildFreshDisk();
			disk.pipeline = {
				line: [],
				search: null,
				depth: 2,
				owedAhead: [],
				deferredFirst: ["n", "m"],
			};

			const { end, actions } = await land(remote, disk);

			expect(end).toEqual(NO_QUEUE);
			expect(taken(actions)).toEqual([["m@m1", "n@n1", "p@p1"]]);
			expect(disk.pipeline?.deferredFirst).toEqual([]);
		});

		it("keeps the precedence of an owed member whose drop finds it pushed again", async () => {
			const remote = buildRemoteOf("m0", {
				m: { sha: "m1", pushedAt: 2, conflicts: ["main"] },
			});
			const disk = buildFreshDisk();
			disk.pipeline = {
				line: [],
				search: null,
				depth: 2,
				owedAhead: [],
				deferredFirst: ["m"],
			};
			const owedAtAsk: (readonly string[] | undefined)[] = [];

			const { end, said } = await land(remote, disk, {
				beforeDelete: (branch, r) => {
					if (branch === "queue/m" && r.refs.get("m")?.sha === "m1")
						r.refs.set("m", { sha: "m2", pushedAt: 3 });
				},
				onAsk: () => owedAtAsk.push(disk.pipeline?.deferredFirst),
			});

			expect(end).toEqual(NO_QUEUE);
			expect(said).toEqual(["m@m1 not dropped: queue/m was pushed again"]);
			expect(owedAtAsk[0]).toEqual(["m"]);
			expect(remote.main).toBe("merge(m0;m2)");
		});

		it("clears the precedence of an owed member that drops, and of one gone from the queue", async () => {
			const remote = buildRemoteOf("m0", {
				p: { sha: "p1", pushedAt: 1, onMain: true },
				m: { sha: "m1", pushedAt: 2, conflicts: ["main"] },
			});
			const disk = buildFreshDisk();
			disk.pipeline = {
				line: [],
				search: null,
				depth: 2,
				owedAhead: [],
				deferredFirst: ["gone", "m"],
			};

			const { end, actions } = await land(remote, disk);

			expect(end).toEqual(NO_QUEUE);
			expect(dropsOf(actions).map((d) => d.name)).toEqual(["m"]);
			expect(disk.pipeline?.deferredFirst).toEqual([]);
		});
	});

	it("drops a member failing alone too from the pass that defers an earlier one, merging it alone no second time (#7080)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2, conflicts: ["a"] },
			c: { sha: "c1", pushedAt: 3, refused: "rule:size-line refused it" },
		});
		const disk = buildFreshDisk();

		const { end, actions } = await land(remote, disk);

		expect(end).toEqual(NO_QUEUE);
		expect(
			actions.flatMap((a) =>
				a.kind === "merge-members"
					? [[a.onto, a.members.map((m) => m.name)]]
					: [],
			),
		).toEqual([
			["m0", ["a", "b", "c"]],
			["m0", ["a"]],
			["merge(m0;a1)", ["b"]],
		]);
		expect(kinds(actions)).not.toContain("merge-alone");
		expect(dropsOf(actions).map((d) => [d.name, d.cause])).toEqual([
			[
				"c",
				{ kind: "refused", name: "c", reason: "rule:size-line refused it" },
			],
		]);
		expect(remote.main).toBe("merge(merge(m0;a1);b1)");
	});

	describe('settles the member a stack pass could not merge at the sha it holds now, paired with "drops a member failing alone too from the pass that defers an earlier one" (#7129)', () => {
		const buildDropBRemote = () =>
			buildRemoteOf("m0", {
				a: { sha: "a1", pushedAt: 1 },
				b: { sha: "b1", pushedAt: 2, conflicts: ["main"] },
			});
		const fakeMergeThenMoveB =
			(remote: Remote, move: () => void) =>
			(onto: string, members: readonly Member[]): MergeResult => {
				const result = fakeMerge(remote, onto, members);
				if (remote.refs.get("b")?.sha === "b1" && members.length > 1) move();
				return result;
			};

		it("takes one pushed again in place of the old sha", async () => {
			const remote = buildDropBRemote();
			const merge = fakeMergeThenMoveB(remote, () =>
				remote.refs.set("b", { sha: "b2", pushedAt: 2 }),
			);

			const { end, actions } = await land(remote, buildFreshDisk(), {
				merge,
			});

			expect(end).toEqual(NO_QUEUE);
			expect(dropsOf(actions)).toEqual([]);
			expect(actions).toContainEqual(
				expect.objectContaining({ kind: "retake-member", was: "b1" }),
			);
			expect(remote.main).toBe("merge(m0;a1,b2)");
		});

		it("leaves one withdrawn without dropping it", async () => {
			const remote = buildDropBRemote();
			const merge = fakeMergeThenMoveB(remote, () => remote.refs.delete("b"));

			const { end, actions } = await land(remote, buildFreshDisk(), {
				merge,
			});

			expect(end).toEqual(NO_QUEUE);
			expect(dropsOf(actions)).toEqual([]);
			expect(actions).toContainEqual(
				expect.objectContaining({ kind: "leave-withdrawn", name: "b" }),
			);
			expect(remote.main).toBe("merge(m0;a1)");
		});
	});

	it("drops nothing when a ref is pushed again before its drop deletes it, landing the new sha, where an unmoved one drops with a ticket (#7150)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1, conflicts: ["main"] },
		});
		const disk = buildFreshDisk();

		const { end, actions } = await land(remote, disk, {
			beforeDelete: (branch, r) => {
				if (branch === "queue/a" && r.refs.get("a")?.sha === "a1")
					r.refs.set("a", { sha: "a2", pushedAt: 2, onMain: true });
			},
		});

		expect(end).toEqual(NO_QUEUE);
		expect(taken(actions)).toEqual([["a@a1"], ["a@a2"]]);
		expect(remote.dropped.size).toBe(0);
		expect(disk.drops).toEqual([]);
		expect(disk.filed).toEqual([]);
		expect(disk.log).not.toContain("drop a@a1");
		expect(remote.main).toBe("a2");
		expect(remote.refs.size).toBe(0);
	});

	it("drops nothing when a ref is withdrawn before its drop deletes it, filing no ticket, where an unmoved one drops with a ticket (#7150)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1, conflicts: ["main"] },
		});
		const disk = buildFreshDisk();

		const { end } = await land(remote, disk, {
			beforeDelete: (branch, r) => {
				if (branch === "queue/a") r.refs.delete("a");
			},
		});

		expect(end).toEqual(NO_QUEUE);
		expect(remote.dropped.size).toBe(0);
		expect(disk.drops).toEqual([]);
		expect(disk.filed).toEqual([]);
		expect(disk.log).not.toContain("drop a@a1");
		expect(remote.main).toBe("m0");
	});

	it("leaves a dropped/<name> holding an earlier drop to its own ticket, taking dropped/<name>-<sha>", async () => {
		const remote = buildRemoteOf(
			"m0",
			{ a: { sha: "a1", pushedAt: 1, conflicts: ["main"] } },
			{ "dropped/a": "a0" },
		);
		const disk = buildFreshDisk();

		const { actions } = await land(remote, disk);

		expect(dropsOf(actions).map((d) => d.ref)).toEqual(["dropped/a-a1"]);
		expect(remote.dropped).toEqual(
			new Map([
				["dropped/a", "a0"],
				["dropped/a-a1", "a1"],
			]),
		);
	});

	const buildRepeatDrop = (
		ticket: number | null,
		dropped: Record<string, string> = {},
		earlier: Partial<Drop> = {},
	) => {
		const remote = buildRemoteOf(
			"m0",
			{ a: { sha: "a1", pushedAt: 1, conflicts: ["main"] } },
			dropped,
		);
		const disk = buildFreshDisk();
		seed(disk, {
			...redPathAtRest(),
			members: [{ name: "a", sha: "a1", pushedAt: 1 }],
			deferred: [],
			dropped: [],
			onto: "m0",
			integration: null,
			phase: "merging",
		});
		if (ticket !== null) disk.tickets.set(ticket, "open");
		disk.drops = [
			{
				name: "a",
				sha: "a1",
				ref: "dropped/a",
				onto: "m0",
				cause: { kind: "conflict", name: "a", files: ["a.txt"] },
				at: NOW,
				ticket,
				...(ticket === null
					? { state: "open" as const, decidedAt: NOW }
					: TICKETED),
				...earlier,
			},
		];
		return { remote, disk };
	};

	it("repeats a drop a crash cut short at its own dropped/<name>, keeping the ticket it filed", async () => {
		const { remote, disk } = buildRepeatDrop(7, { "dropped/a": "a1" });

		const { end, actions } = await land(remote, disk);

		expect(end).toEqual(NO_QUEUE);
		expect(kinds(actions)).toEqual(["merge-members", "drop-member", "exit"]);
		expect(disk.drops.map((d) => [d.ref, d.ticket])).toEqual([
			["dropped/a", 7],
		]);
		expect(disk.filed).toEqual([]);
		expect(remote.refs.size).toBe(0);
	});

	it("voids an unticketed drop a crash cut short before its dropped/<name>, its ref withdrawn since, where one finished after its records drops (#7150)", async () => {
		const { remote, disk } = buildRepeatDrop(null);

		const { end } = await land(remote, disk, {
			beforeDelete: (branch, r) => {
				if (branch === "queue/a") r.refs.delete("a");
			},
		});

		expect(end).toEqual(NO_QUEUE);
		expect(disk.drops).toEqual([]);
		expect(disk.filed).toEqual([]);
		expect(remote.dropped.size).toBe(0);
	});

	it("keeps a ticketed drop a crash cut short, its ref pushed again since, as one repeated at its own dropped/<name> keeps the ticket it filed (#7150)", async () => {
		const { remote, disk } = buildRepeatDrop(7);

		await land(remote, disk, {
			beforeDelete: (branch, r) => {
				if (branch === "queue/a" && r.refs.get("a")?.sha === "a1")
					r.refs.set("a", { sha: "a2", pushedAt: 2, onMain: true });
			},
		});

		expect(disk.drops.map((d) => [d.ref, d.sha, d.ticket])).toEqual([
			["dropped/a", "a1", 7],
		]);
		expect(remote.dropped).toEqual(new Map([["dropped/a", "a1"]]));
		expect(disk.filed).toEqual([]);
		expect(remote.main).toBe("a2");
	});

	it("deletes the dropped/<name> it recreated for a sha whose earlier drop was reaped, its ref withdrawn since, where one decided afresh keeps it (#7150)", async () => {
		const { remote, disk } = buildRepeatDrop(7, {}, { reapedAt: NOW - 1000 });
		disk.tickets.set(7, "closed");

		await land(remote, disk, {
			beforeDelete: (branch, r) => {
				if (branch === "queue/a") r.refs.delete("a");
			},
		});

		expect(disk.drops.map((d) => [d.ticket, d.reapedAt])).toEqual([
			[7, NOW - 1000],
		]);
		expect(remote.dropped.size).toBe(0);
		expect(disk.filed).toEqual([]);
	});

	it("files again, before the run ends, a fix ticket that would not file, having landed the rest", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1, conflicts: ["main"] },
			b: { sha: "b1", pushedAt: 2, onMain: true },
		});
		const disk = buildFreshDisk();
		let faults = 1;

		const { end, said } = await land(remote, disk, {
			fileFault: () =>
				faults-- > 0 ? new Error("file-issue: refused") : undefined,
		});

		expect(end).toEqual(NO_QUEUE);
		expect(said).toEqual([
			"fix ticket for dropped/a not filed, filed again before this run ends: file-issue: refused",
			"Filed #100: https://x/100",
		]);
		expect(disk.drops.map((d) => d.ticket)).toEqual([100]);
		expect(remote.main).toBe("b1");
	});

	it("files again a fix ticket that would not file before a run a batch step ends, as on no verdict", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1, conflicts: ["main"] },
			b: { sha: "b1", pushedAt: 2, onMain: true },
		});
		const disk = buildFreshDisk();
		let faults = 1;

		const { end, said } = await land(remote, disk, {
			fileFault: () =>
				faults-- > 0 ? new Error("file-issue: refused") : undefined,
			verdict: () => ({ kind: "unknown", reason: "no run at the sha" }),
		});

		expect(end.reason).toMatch(/^no verdict at /);
		expect(said).toEqual([
			"fix ticket for dropped/a not filed, filed again before this run ends: file-issue: refused",
			"Filed #100: https://x/100",
		]);
		expect(disk.drops.map((d) => d.ticket)).toEqual([100]);
	});

	it("leaves a fix ticket that fails to file twice to the next run, which files it with no queue ref waiting", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1, conflicts: ["main"] },
		});
		const disk = buildFreshDisk();

		const first = await land(remote, disk, {
			fileFault: () => new Error("file-issue: refused"),
		});

		expect(first.end).toEqual(NO_QUEUE);
		expect(first.said).toEqual([
			"fix ticket for dropped/a not filed, filed again before this run ends: file-issue: refused",
			"fix ticket for dropped/a not filed again: file-issue: refused; left for the next run",
		]);
		expect(disk.drops.map((d) => [d.state, d.ticket])).toEqual([
			["open", null],
		]);

		const second = await land(remote, disk);

		expect(second.end).toEqual(NO_QUEUE);
		expect(disk.filed.map((f) => f.drop.ref)).toEqual(["dropped/a"]);
		expect(disk.drops.map((d) => [d.state, d.ticket])).toEqual([
			["ticketed", 100],
		]);
	});

	it('keeps the run going past a fix ticket the tracker refuses, naming the refusal, and files it on the next run (#7168; pairs with "leaves a fix ticket that fails to file twice to the next run")', async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1, conflicts: ["main"] },
			b: { sha: "b1", pushedAt: 2, onMain: true },
		});
		const disk = buildFreshDisk();
		const refusal =
			"fix ticket for a commit on queue/a not filed: file-issue: refused: - rule:x";

		const first = await land(remote, disk, {
			fileFault: () =>
				new FilingRefusedError(
					"fix ticket for a commit on queue/a not filed: file-issue: refused:\n  - rule:x\n",
				),
		});

		expect(first.end).toEqual(NO_QUEUE);
		expect(first.said).toContain(
			`fix ticket for dropped/a refused: ${refusal}; left for the next run`,
		);
		expect(disk.drops.map((d) => [d.ticket, d.filingRefused])).toEqual([
			[null, refusal],
		]);

		await land(remote, disk);

		expect(disk.drops.map((d) => [d.ticket, d.filingRefused])).toEqual([
			[100, undefined],
		]);
	});

	it("finishes a drop a crash cut short after its records, so the member never lands once it would merge", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1, conflicts: ["main"] },
			b: { sha: "b1", pushedAt: 2, onMain: true },
		});
		const disk = buildFreshDisk();

		const first = await land(remote, disk, {
			fault: (call) => (call === "createRef" ? new Error("killed") : undefined),
		});
		remote.refs.set("a", { sha: "a1", pushedAt: 1 });
		const second = await land(remote, disk);

		expect(first.end).toEqual({
			kind: "exit",
			reason: "stopped on an error: killed",
		});
		expect(kinds(second.actions).slice(0, 3)).toEqual([
			"drop-member",
			"file-fix-ticket",
			"merge-members",
		]);
		expect(second.end).toEqual(NO_QUEUE);
		expect(remote.dropped).toEqual(new Map([["dropped/a", "a1"]]));
		expect(remote.main).toBe("b1");
		expect(remote.refs.size).toBe(0);
		expect(disk.filed.map((f) => f.drop.ref)).toEqual(["dropped/a"]);
		expect(disk.log).toEqual([
			"take a@a1",
			"take b@b1",
			"drop a@a1",
			"land b@b1",
		]);
	});

	it("finishes a drop a crash cut short after its drop record but before the batch record, never testing the member again", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();
		const a = { name: "a", sha: "a1", pushedAt: 1 };
		seed(disk, {
			...redPathAtRest(),
			members: [a, { name: "b", sha: "b1", pushedAt: 2 }],
			deferred: [],
			dropped: [],
			onto: "m0",
			integration: "merge(m0;a1,b1)",
			phase: "isolating",
			blame: { files: ["scripts/a.test.ts"], base: [], members: ["a", "b"] },
			isolated: [
				{ name: "a", sha: "a1", iso: "merge(m0;a1)" },
				{ name: "b", sha: "b1", iso: "merge(m0;b1)" },
			],
		});
		disk.drops = [
			{
				name: "a",
				sha: "a1",
				ref: "dropped/a",
				onto: "m0",
				cause: {
					kind: "red",
					name: "a",
					files: ["scripts/a.test.ts"],
					iso: "merge(m0;a1)",
				},
				ticket: null,
				at: NOW,
				...OPEN,
			},
		];
		disk.verdicts.set(verdictKey("merge(m0;b1)", ["scripts/a.test.ts"], 1), {
			kind: "green",
			run: 1,
		});

		const { end, actions, asked } = await land(remote, disk);

		expect(end).toEqual(NO_QUEUE);
		expect(kinds(actions).slice(0, 2)).toEqual([
			"drop-member",
			"file-fix-ticket",
		]);
		expect(asked.filter((x) => x.includes("a1") && !x.includes("b1"))).toEqual(
			[],
		);
		expect(taken(actions)).toEqual([["b@b1"]]);
		expect(remote.main).toBe("merge(m0;b1)");
		expect(remote.dropped).toEqual(new Map([["dropped/a", "a1"]]));
	});
});

describe("a drop owed a decision (#4950)", () => {
	const buildDropped = (sha: string, over: Partial<Drop> = {}): Drop => ({
		name: "a",
		sha,
		ref: "dropped/a",
		onto: "m0",
		cause: { kind: "conflict", name: "a", files: ["a.txt"] },
		ticket: null,
		at: NOW - DAY,
		state: "open",
		decidedAt: NOW - DAY,
		...over,
	});
	const ticketed = (sha: string, ticket: number, over: Partial<Drop> = {}) =>
		buildDropped(sha, { ticket, state: "ticketed", ...over });

	it("files nothing while the owning session works, and one ticket once it has stopped, with no queue ref waiting", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1, conflicts: ["main"] },
		});
		const disk = buildFreshDisk();

		const first = await land(remote, disk, {
			owningSessionState: () => "working",
		});

		expect(first.end).toEqual(NO_QUEUE);
		expect(disk.filed).toEqual([]);
		expect(remote.dropped).toEqual(new Map([["dropped/a", "a1"]]));
		expect(disk.drops.map((d) => [d.state, d.ticket])).toEqual([
			["open", null],
		]);

		const second = await land(remote, disk, {
			owningSessionState: () => "stopped",
		});

		expect(second.end).toEqual(NO_QUEUE);
		expect(disk.filed).toEqual([
			{
				drop: expect.objectContaining({ name: "a", sha: "a1" }),
				held: [{ ref: "dropped/a", sha: "a1" }],
			},
		]);
		expect(disk.drops.map((d) => [d.state, d.ticket, d.decidedAt])).toEqual([
			["ticketed", 100, NOW],
		]);
	});

	it.each([
		{
			was: "settled and reaped",
			earlier: {
				state: "settled",
				settled: { ref: "main", sha: "m9", how: "in its history" },
				reapedAt: NOW - 1000,
			},
		},
		{
			was: "ticketed, its ticket closed and its ref reaped",
			earlier: { state: "ticketed", ticket: 7, reapedAt: NOW - 1000 },
		},
		{
			was: "ticketed and its ticket closed, its ref not yet reaped",
			earlier: { state: "ticketed", ticket: 7 },
		},
	] as const)(
		"decides afresh a sha dropped again after its earlier drop was $was: its dropped ref kept, one ticket filed",
		async ({ earlier }) => {
			const remote = buildRemoteOf("m0", {
				a: { sha: "a1", pushedAt: 1, conflicts: ["main"] },
			});
			const disk = buildFreshDisk();
			disk.tickets.set(7, "closed");
			disk.drops = [buildDropped("a1", earlier)];

			const { end } = await land(remote, disk);

			expect(end).toEqual(NO_QUEUE);
			expect(disk.filed.map((f) => f.drop.ref)).toEqual(["dropped/a"]);
			expect(disk.drops.map((d) => [d.state, d.ticket, d.reapedAt])).toEqual([
				["ticketed", 101, undefined],
			]);
			expect(remote.dropped).toEqual(new Map([["dropped/a", "a1"]]));
		},
	);

	it("closes again the ticket an unticketed drop reopened once main holds its work, keeping its dropped ref for the next run where that fails (#7930)", async () => {
		const remote = buildRemoteOf("m0", {}, { "dropped/a": "a1" });
		const disk = buildFreshDisk();
		disk.drops = [buildDropped("a1")];

		const first = await land(remote, disk, {
			onMain: ["a1"],
			citedFault: () => new Error("gh: HTTP 403"),
		});

		expect(first.said).toEqual([
			"fix ticket for dropped/a never filed, and the ticket the drop reopened not closed again: gh: HTTP 403; left for the next run",
		]);
		expect(remote.dropped.has("dropped/a")).toBe(true);

		await land(remote, disk, { onMain: ["a1"] });

		expect(disk.citedClosed).toEqual([{ ticket: null, main: "m0" }]);
		expect(remote.dropped.size).toBe(0);
	});

	it("settles a drop whose sha main already holds: no ticket, its dropped ref deleted, a settle row", async () => {
		const remote = buildRemoteOf("m0", {}, { "dropped/a": "a1" });
		const disk = buildFreshDisk();
		disk.drops = [buildDropped("a1")];

		const { end } = await land(remote, disk, { onMain: ["a1"] });

		expect(end).toEqual(NO_QUEUE);
		expect(disk.filed).toEqual([]);
		expect(remote.dropped.size).toBe(0);
		expect(disk.log).toEqual(["settle a@a1"]);
		expect(disk.drops).toEqual([
			{
				...buildDropped("a1"),
				state: "settled",
				decidedAt: NOW,
				settled: {
					ref: "main",
					sha: "m0",
					how: "the dropped tip is in its history",
				},
				reapedAt: NOW,
			},
		]);
	});

	it("holds a drop behind a newer push of its queue ref, though its owning session stopped, and settles it once that push lands", async () => {
		const remote = buildRemoteOf(
			"m0",
			{ a: { sha: "a2", pushedAt: 2, onMain: true } },
			{ "dropped/a": "a1" },
		);
		const disk = buildFreshDisk();
		disk.drops = [buildDropped("a1")];

		const { end } = await land(remote, disk);

		expect(end).toEqual(NO_QUEUE);
		expect(disk.filed).toEqual([]);
		expect(remote.main).toBe("a2");
		expect(remote.dropped.size).toBe(0);
		expect(disk.log).toEqual(["take a@a2", "land a@a2", "settle a@a1"]);
		expect(disk.drops.map((d) => [d.state, d.settled?.sha])).toEqual([
			["settled", "a2"],
		]);
	});

	it("updates the branch's open ticket on a further drop, naming every dropped ref the branch holds, and files no second", async () => {
		const remote = buildRemoteOf(
			"m0",
			{ a: { sha: "a2", pushedAt: 2, conflicts: ["main"] } },
			{ "dropped/a": "a1" },
		);
		const disk = buildFreshDisk();
		disk.tickets.set(7, "open");
		disk.titled.set("a", 7);
		disk.drops = [ticketed("a1", 7)];

		const { end } = await land(remote, disk);

		expect(end).toEqual(NO_QUEUE);
		expect(disk.filed).toEqual([]);
		expect(disk.updated).toEqual([
			{
				ticket: 7,
				sha: "a2",
				held: [
					{ ref: "dropped/a-a2", sha: "a2" },
					{ ref: "dropped/a", sha: "a1" },
				],
			},
		]);
		expect(disk.drops.map((d) => [d.sha, d.state, d.ticket])).toEqual([
			["a1", "ticketed", 7],
			["a2", "ticketed", 7],
		]);
	});

	it("files one ticket for a branch dropped twice with none, on its newest drop", async () => {
		const remote = buildRemoteOf(
			"m0",
			{},
			{ "dropped/a": "a1", "dropped/a-a2": "a2" },
		);
		const disk = buildFreshDisk();
		disk.drops = [
			buildDropped("a1", { at: NOW - 2 * DAY }),
			buildDropped("a2", { ref: "dropped/a-a2" }),
		];

		await land(remote, disk);

		expect(disk.filed.map((f) => [f.drop.sha, f.held.length])).toEqual([
			["a2", 2],
		]);
		expect(disk.drops.map((d) => d.ticket)).toEqual([100, 100]);
	});

	it("closes the ticket of a ticketed drop whose sha reaches main, naming that main, logs a close row and deletes its dropped ref", async () => {
		const remote = buildRemoteOf("m9", {}, { "dropped/a": "a1" });
		const disk = buildFreshDisk();
		disk.tickets.set(7, "open");
		disk.drops = [ticketed("a1", 7)];

		const { end } = await land(remote, disk, {
			onMain: ["a1"],
			owningSessionState: () => "working",
		});

		expect(end).toEqual(NO_QUEUE);
		expect(disk.closed).toEqual([{ ticket: 7, main: "m9" }]);
		expect(disk.citedClosed).toEqual([{ ticket: 7, main: "m9" }]);
		expect(disk.tickets.get(7)).toBe("closed");
		expect(disk.log).toEqual(["close a@a1"]);
		expect(remote.dropped.size).toBe(0);
		expect(
			disk.drops.map((d) => [d.state, d.settled?.sha, d.reapedAt]),
		).toEqual([["settled", "m9", NOW]]);
	});

	it("closes the ticket of a ticketed drop whose every commit reached main as a patch-identical twin, though its sha never did (#6054)", async () => {
		const remote = buildRemoteOf("m9", {}, { "dropped/a": "a1" });
		const disk = buildFreshDisk();
		disk.tickets.set(7, "open");
		disk.drops = [ticketed("a1", 7)];

		const { end } = await land(remote, disk, { twinned: ["a1"] });

		expect(end).toEqual(NO_QUEUE);
		expect(disk.closed).toEqual([{ ticket: 7, main: "m9" }]);
		expect(disk.log).toEqual(["close a@a1"]);
		expect(remote.dropped.size).toBe(0);
		expect(disk.drops.map((d) => [d.state, d.settled?.sha])).toEqual([
			["settled", "m9"],
		]);
	});

	it("settles an unticketed drop whose every commit reached main as a twin before a queue ref of its name lands (#6054)", async () => {
		const remote = buildRemoteOf(
			"m0",
			{ a: { sha: "a2", pushedAt: 2 } },
			{ "dropped/a": "a1" },
		);
		const disk = buildFreshDisk();
		disk.drops = [buildDropped("a1")];

		await land(remote, disk, { twinned: ["a1"] });

		expect(disk.filed).toEqual([]);
		expect(remote.dropped.size).toBe(0);
		expect(disk.log).toEqual(["settle a@a1", "take a@a2", "land a@a2"]);
		expect(disk.drops.map((d) => [d.state, d.settled?.sha])).toEqual([
			["settled", "m0"],
		]);
	});

	it("leaves a ticketed drop standing while one of its commits has no twin on main (#6054)", async () => {
		const remote = buildRemoteOf("m9", {}, { "dropped/a": "a1" });
		const disk = buildFreshDisk();
		disk.tickets.set(7, "open");
		disk.drops = [ticketed("a1", 7)];

		const twinAsks: string[] = [];

		await land(remote, disk, { twinned: [], twinAsks });

		expect(twinAsks).toEqual(["a1@m9"]);
		expect(disk.closed).toEqual([]);
		expect(disk.tickets.get(7)).toBe("open");
		expect(remote.dropped).toEqual(new Map([["dropped/a", "a1"]]));
		expect(disk.drops.map((d) => d.state)).toEqual(["ticketed"]);
	});

	it("closes the ticket once for a branch's two ticketed drops when a newer push of its queue ref has landed, deleting both dropped refs", async () => {
		const remote = buildRemoteOf(
			"m0",
			{},
			{ "dropped/a": "a1", "dropped/a-a2": "a2" },
		);
		const disk = buildFreshDisk();
		disk.tickets.set(7, "open");
		disk.drops = [
			ticketed("a1", 7, { at: NOW - 2 * DAY }),
			ticketed("a2", 7, { ref: "dropped/a-a2" }),
		];
		disk.landedAt = [{ name: "a", at: NOW - 1000 }];

		const { end } = await land(remote, disk);

		expect(end).toEqual(NO_QUEUE);
		expect(disk.closed).toEqual([{ ticket: 7, main: "m0" }]);
		expect(remote.dropped.size).toBe(0);
		expect(disk.log).toEqual(["close a@a2"]);
	});

	const buildUnlanded = (): Verdict => ({
		kind: "unknown",
		reason: "no run at the sha",
	});

	const chain = (sha: string, ticket: number, at: number) =>
		ticketed(sha, ticket, {
			name: `implement-50-${sha}`,
			ref: `dropped/implement-50-${sha}`,
			at,
		});

	it("closes each ticket of a three-drop chain a live queue ref for the same ticket carries, naming that ref and how, before it lands (#7117)", async () => {
		const remote = buildRemoteOf(
			"m0",
			{ "implement-50-d": { sha: "d1", pushedAt: 4 } },
			{
				"dropped/implement-50-a1": "a1",
				"dropped/implement-50-b1": "b1",
				"dropped/implement-50-c1": "c1",
			},
		);
		const disk = buildFreshDisk();
		for (const n of [7, 8, 9]) disk.tickets.set(n, "open");
		disk.drops = [
			chain("a1", 7, NOW - 3 * DAY),
			chain("b1", 8, NOW - 2 * DAY),
			chain("c1", 9, NOW - DAY),
		];

		await land(remote, disk, {
			carried: {
				"a1@d1":
					"a Relands line in c9 names b1, a re-land carrying the dropped tip",
				"b1@d1": "the dropped tip is in its history",
				"c1@d1": "a Relands line in c9 names the dropped tip",
			},
			verdict: buildUnlanded,
		});

		expect(disk.closedBy).toEqual([
			{
				ticket: 9,
				ref: "queue/implement-50-d",
				sha: "d1",
				how: "a Relands line in c9 names the dropped tip",
			},
			{
				ticket: 8,
				ref: "queue/implement-50-d",
				sha: "d1",
				how: "the dropped tip is in its history",
			},
			{
				ticket: 7,
				ref: "queue/implement-50-d",
				sha: "d1",
				how: "a Relands line in c9 names b1, a re-land carrying the dropped tip",
			},
		]);
		expect(disk.log.slice(0, 3)).toEqual([
			"close implement-50-c1@c1",
			"close implement-50-b1@b1",
			"close implement-50-a1@a1",
		]);
		expect(remote.dropped.size).toBe(3);
		expect(disk.drops.map((d) => [d.settled?.ref, d.settled?.sha])).toEqual([
			["queue/implement-50-d", "d1"],
			["queue/implement-50-d", "d1"],
			["queue/implement-50-d", "d1"],
		]);
	});

	it("keeps a queue-carried drop's dropped ref once its ticket closes, and reaps it once main carries it (#7117)", async () => {
		const remote = buildRemoteOf(
			"m0",
			{ "implement-50-d": { sha: "d1", pushedAt: 4 } },
			{ "dropped/implement-50-a1": "a1" },
		);
		const disk = buildFreshDisk();
		disk.tickets.set(7, "open");
		disk.drops = [chain("a1", 7, NOW - DAY)];

		await land(remote, disk, {
			carried: { "a1@d1": "the dropped tip is in its history" },
			verdict: buildUnlanded,
		});

		expect(disk.tickets.get(7)).toBe("closed");
		expect(disk.citedClosed).toEqual([]);
		expect(remote.dropped).toEqual(
			new Map([["dropped/implement-50-a1", "a1"]]),
		);
		expect(
			disk.drops.map((d) => [d.state, d.settled?.ref, d.reapedAt]),
		).toEqual([["settled", "queue/implement-50-d", undefined]]);

		remote.refs.delete("implement-50-d");
		await land(remote, disk, { onMain: ["a1"] });

		expect(remote.dropped.size).toBe(0);
		expect(disk.reopened).toEqual([]);
		expect(disk.closed).toEqual([{ ticket: 7, main: "d1" }]);
		expect(disk.citedClosed).toEqual([{ ticket: 7, main: "m0" }]);
		expect(disk.drops.map((d) => [d.settled?.ref, d.reapedAt])).toEqual([
			["main", NOW],
		]);
	});

	it("reopens a drop's ticket and keeps its dropped ref once the queue ref it settled in is withdrawn unlanded (#7260)", async () => {
		const remote = buildRemoteOf(
			"m0",
			{ "implement-50-d": { sha: "d1", pushedAt: 4 } },
			{ "dropped/implement-50-a1": "a1" },
		);
		const disk = buildFreshDisk();
		disk.tickets.set(7, "open");
		disk.drops = [chain("a1", 7, NOW - DAY)];
		const carried = { "a1@d1": "the dropped tip is in its history" };

		await land(remote, disk, { carried, verdict: buildUnlanded });

		expect(disk.tickets.get(7)).toBe("closed");
		remote.refs.delete("implement-50-d");
		const { actions } = await land(remote, disk, { carried });

		expect(disk.reopened).toEqual([
			{ ticket: 7, left: "queue/implement-50-d" },
		]);
		expect(disk.tickets.get(7)).toBe("open");
		expect(remote.dropped).toEqual(
			new Map([["dropped/implement-50-a1", "a1"]]),
		);
		expect(
			disk.drops.map((d) => [d.state, d.ticket, d.settled, d.reapedAt]),
		).toEqual([["ticketed", 7, undefined, undefined]]);
		expect(
			actions.flatMap((a) =>
				a.kind === "unsettle-drop" ? [buildQueueActionLine(a)] : [],
			),
		).toEqual([
			"unsettle-drop dropped/implement-50-a1@a1: queue/implement-50-d@d1 left unlanded, reopening #7",
		]);
	});

	it("files a fix ticket in place of one the tracker refuses to reopen once the carrier leaves unlanded (#7260)", async () => {
		const remote = buildRemoteOf(
			"m0",
			{ "implement-50-d": { sha: "d1", pushedAt: 4 } },
			{ "dropped/implement-50-a1": "a1" },
		);
		const disk = buildFreshDisk();
		disk.tickets.set(7, "open");
		disk.drops = [chain("a1", 7, NOW - DAY)];
		const carried = { "a1@d1": "the dropped tip is in its history" };

		await land(remote, disk, { carried, verdict: buildUnlanded });
		remote.refs.delete("implement-50-d");
		const { said } = await land(remote, disk, {
			carried,
			reopenFault: () => new Error("HTTP 403: locked"),
		});

		expect(disk.tickets.get(7)).toBe("closed");
		expect(disk.filed.map((f) => f.drop.sha)).toEqual(["a1"]);
		expect(disk.drops.map((d) => [d.state, d.ticket])).toEqual([
			["ticketed", 101],
		]);
		expect(remote.dropped.size).toBe(1);
		expect(said).toContainEqual(
			expect.stringContaining("#7 not reopened for dropped/implement-50-a1"),
		);
	});

	it("keeps a drop settled and its ticket closed where the ticket's state will not read once its carrier leaves, leaving it to the next run (#7260)", async () => {
		const remote = buildRemoteOf("m0", {}, { "dropped/implement-50-a1": "a1" });
		const disk = buildFreshDisk();
		disk.drops = [
			{
				...chain("a1", 7, NOW - DAY),
				state: "settled",
				settled: {
					ref: "queue/implement-50-d",
					sha: "d1",
					how: "the dropped tip is in its history",
				},
			},
		];

		const { said } = await land(remote, disk);

		expect(disk.reopened).toEqual([]);
		expect(disk.filed).toEqual([]);
		expect(disk.drops.map((d) => [d.state, d.ticket])).toEqual([
			["settled", 7],
		]);
		expect(remote.dropped.size).toBe(1);
		expect(said).toContainEqual(
			"fix ticket for dropped/implement-50-a1 not reopened, #7's state unread: no issue #7; left for the next run",
		);
	});

	it("reaps a drop settled in a queue ref on main, reopening nothing, once its own branch has landed after it though main does not carry its tip (#7260)", async () => {
		const remote = buildRemoteOf("m0", {}, { "dropped/implement-50-a1": "a1" });
		const disk = buildFreshDisk();
		disk.tickets.set(7, "closed");
		disk.drops = [
			{
				...chain("a1", 7, NOW - DAY),
				state: "settled",
				settled: {
					ref: "queue/implement-50-d",
					sha: "d1",
					how: "the dropped tip is in its history",
				},
			},
		];
		disk.landedAt = [{ name: "implement-50-a1", at: NOW - 1000 }];

		await land(remote, disk);

		expect(disk.reopened).toEqual([]);
		expect(disk.drops.map((d) => [d.settled?.ref, d.reapedAt])).toEqual([
			["main", NOW],
		]);
		expect(remote.dropped.size).toBe(0);
	});

	it("returns a drop to standing under its ticket, reopening nothing, where that ticket was reopened by hand before its carrier left (#7260)", async () => {
		const remote = buildRemoteOf("m0", {}, { "dropped/implement-50-a1": "a1" });
		const disk = buildFreshDisk();
		disk.tickets.set(7, "open");
		disk.drops = [
			{
				...chain("a1", 7, NOW - DAY),
				state: "settled",
				settled: {
					ref: "queue/implement-50-d",
					sha: "d1",
					how: "the dropped tip is in its history",
				},
			},
		];

		await land(remote, disk);

		expect(disk.reopened).toEqual([]);
		expect(disk.drops.map((d) => [d.state, d.ticket, d.settled])).toEqual([
			["ticketed", 7, undefined],
		]);
		expect(remote.dropped.size).toBe(1);
	});

	it("reaps an older drop and leaves its shared ticket closed once that ticket is closed by hand while a newer drop of the same branch carries it (#7260)", async () => {
		const remote = buildRemoteOf(
			"m0",
			{},
			{ "dropped/a-a1": "a1", "dropped/a-a2": "a2" },
		);
		const disk = buildFreshDisk();
		disk.tickets.set(7, "open");
		disk.drops = [
			ticketed("a1", 7, { ref: "dropped/a-a1", at: NOW - 2 * DAY }),
			ticketed("a2", 7, { ref: "dropped/a-a2", at: NOW - DAY }),
		];
		const carried = { "a1@a2": "the dropped tip is in its history" };

		await land(remote, disk, { carried });

		expect(disk.drops.map((d) => d.settled?.ref)).toEqual([
			"dropped/a-a2",
			undefined,
		]);
		disk.tickets.set(7, "closed");
		await land(remote, disk, { carried });

		expect(disk.reopened).toEqual([]);
		expect(disk.tickets.get(7)).toBe("closed");
		expect(remote.dropped.size).toBe(0);
	});

	it("reopens an older drop's ticket once the newer drop carrying it has its ticket closed by hand (#7260)", async () => {
		const remote = buildRemoteOf(
			"m0",
			{},
			{
				"dropped/implement-50-a1": "a1",
				"dropped/implement-50-b1": "b1",
			},
		);
		const disk = buildFreshDisk();
		for (const n of [7, 8]) disk.tickets.set(n, "open");
		disk.drops = [chain("a1", 7, NOW - 2 * DAY), chain("b1", 8, NOW - DAY)];
		const carried = { "a1@b1": "the dropped tip is in its history" };

		await land(remote, disk, { carried });

		expect(disk.tickets.get(7)).toBe("closed");
		disk.tickets.set(8, "closed");
		await land(remote, disk, { carried });

		expect(disk.reopened).toEqual([
			{ ticket: 7, left: "dropped/implement-50-b1" },
		]);
		expect(remote.dropped).toEqual(
			new Map([["dropped/implement-50-a1", "a1"]]),
		);
	});

	it("closes the older tickets of a three-drop chain that ends in a dropped ref, leaving the newest open and every dropped ref kept (#7117)", async () => {
		const remote = buildRemoteOf(
			"m0",
			{},
			{
				"dropped/implement-50-a1": "a1",
				"dropped/implement-50-b1": "b1",
				"dropped/implement-50-c1": "c1",
			},
		);
		const disk = buildFreshDisk();
		for (const n of [7, 8, 9]) disk.tickets.set(n, "open");
		disk.drops = [
			chain("a1", 7, NOW - 3 * DAY),
			chain("b1", 8, NOW - 2 * DAY),
			chain("c1", 9, NOW - DAY),
		];

		await land(remote, disk, {
			carried: {
				"a1@c1":
					"a Relands line in c9 names b1, a re-land carrying the dropped tip",
				"b1@c1": "the dropped tip is in its history",
			},
		});

		expect(disk.closedBy).toEqual([
			{
				ticket: 8,
				ref: "dropped/implement-50-c1",
				sha: "c1",
				how: "the dropped tip is in its history",
			},
			{
				ticket: 7,
				ref: "dropped/implement-50-c1",
				sha: "c1",
				how: "a Relands line in c9 names b1, a re-land carrying the dropped tip",
			},
		]);
		expect(disk.tickets.get(9)).toBe("open");
		expect(remote.dropped.size).toBe(3);
	});

	const buildRelandedTwin = () => {
		const remote = buildRemoteOf("m0", {}, { "dropped/implement-50-a1": "a1" });
		const disk = buildFreshDisk();
		disk.tickets.set(7, "open");
		disk.tickets.set(8, "closed");
		disk.drops = [chain("a1", 7, NOW - 2 * DAY), chain("b1", 8, NOW - DAY)];
		return { remote, disk };
	};
	const relandedB1 = { "b1@m0": "a Relands line in r9 names the dropped tip" };

	it("closes and reaps an earlier same-ticket drop whose code diff matches a later drop a Relands line on main names, though main holds neither its commits nor a merge of it (#7330)", async () => {
		const { remote, disk } = buildRelandedTwin();
		disk.drops = [
			disk.drops[0],
			{
				...disk.drops[1],
				state: "settled",
				settled: { ref: "main", sha: "m0", how: relandedB1["b1@m0"] },
				reapedAt: NOW - DAY,
			},
		];

		await land(remote, disk, {
			carried: relandedB1,
			codeDiffs: { a1: "p1", b1: "p1" },
		});

		expect(disk.closedBy).toEqual([
			{
				ticket: 7,
				ref: "main",
				sha: "m0",
				how: "its code diff matches `dropped/implement-50-b1` at b1, which `main` holds: a Relands line in r9 names the dropped tip",
			},
		]);
		expect(remote.dropped.size).toBe(0);
	});

	it("reaps a drop settled in a since-withdrawn queue ref, reopening nothing, once main holds a same-ticket drop of equal code diff (#7330)", async () => {
		const { remote, disk } = buildRelandedTwin();
		disk.tickets.set(7, "closed");
		const [a1, b1] = disk.drops;
		disk.drops = [
			{
				...a1,
				state: "settled",
				settled: {
					ref: "queue/implement-50-d",
					sha: "d1",
					how: "the dropped tip is in its history",
				},
			},
			{
				...b1,
				state: "settled",
				settled: { ref: "main", sha: "m0", how: relandedB1["b1@m0"] },
				reapedAt: NOW - DAY,
			},
		];

		await land(remote, disk, {
			carried: relandedB1,
			codeDiffs: { a1: "p1", b1: "p1" },
		});

		expect(remote.dropped.size).toBe(0);
		expect(disk.reopened).toEqual([]);
		expect(disk.drops[0]?.settled?.ref).toBe("main");
		expect(disk.drops[0]?.reapedAt).toBe(NOW);
	});

	it("leaves open an earlier same-ticket drop whose code diff differs from the drop a Relands line on main names (#7330)", async () => {
		const { remote, disk } = buildRelandedTwin();

		await land(remote, disk, {
			carried: relandedB1,
			codeDiffs: { a1: "p1", b1: "p2" },
		});

		expect(disk.tickets.get(7)).toBe("open");
		expect(remote.dropped.get("dropped/implement-50-a1")).toBe("a1");
	});

	it("leaves open a drop whose code diff matches another ticket's drop that main holds (#7330)", async () => {
		const { remote, disk } = buildRelandedTwin();
		disk.drops = [
			disk.drops[0],
			ticketed("b1", 8, {
				name: "implement-51-b1",
				ref: "dropped/implement-51-b1",
				at: NOW - DAY,
			}),
		];

		await land(remote, disk, {
			carried: relandedB1,
			codeDiffs: { a1: "p1", b1: "p1" },
		});

		expect(disk.tickets.get(7)).toBe("open");
		expect(remote.dropped.get("dropped/implement-50-a1")).toBe("a1");
	});

	it("leaves open a carried drop's ticket a live session claims (#7117)", async () => {
		const remote = buildRemoteOf(
			"m0",
			{ "implement-50-d": { sha: "d1", pushedAt: 4 } },
			{ "dropped/implement-50-a1": "a1" },
		);
		const disk = buildFreshDisk();
		disk.tickets.set(7, "open");
		disk.drops = [chain("a1", 7, NOW - DAY)];

		await land(remote, disk, {
			carried: { "a1@d1": "the dropped tip is in its history" },
			claimed: [7],
		});

		expect(disk.closed).toEqual([]);
		expect(disk.tickets.get(7)).toBe("open");
		expect(remote.dropped).toEqual(
			new Map([["dropped/implement-50-a1", "a1"]]),
		);
	});

	it("leaves open a carried drop's ticket a live session claims after the run first read its claims (#7117)", async () => {
		const remote = buildRemoteOf(
			"m0",
			{ "implement-50-d": { sha: "d1", pushedAt: 4 } },
			{ "dropped/implement-50-a1": "a1" },
		);
		const disk = buildFreshDisk();
		disk.tickets.set(7, "open");
		disk.drops = [chain("a1", 7, NOW - DAY)];
		let reads = 0;

		await land(remote, disk, {
			carried: { "a1@d1": "the dropped tip is in its history" },
			claimed: () => {
				reads += 1;
				return reads > 1;
			},
		});

		expect(reads).toBeGreaterThan(1);
		expect(disk.closed).toEqual([]);
		expect(disk.tickets.get(7)).toBe("open");
		expect(disk.drops.map((d) => d.state)).toEqual(["ticketed"]);
	});

	it("never asks another ticket's queue ref whether it carries a drop, though it would (#7117)", async () => {
		const remote = buildRemoteOf(
			"m0",
			{ "implement-51-e": { sha: "e1", pushedAt: 4 } },
			{ "dropped/implement-50-a1": "a1" },
		);
		const disk = buildFreshDisk();
		disk.tickets.set(7, "open");
		disk.drops = [chain("a1", 7, NOW - DAY)];
		const twinAsks: string[] = [];

		await land(remote, disk, {
			carried: { "a1@e1": "the dropped tip is in its history" },
			twinAsks,
		});

		expect(twinAsks.filter((a) => a.endsWith("@e1"))).toEqual([]);
		expect(disk.tickets.get(7)).toBe("open");
	});

	it("leaves a ticketed drop's ticket open while only an older drop of its branch is on main", async () => {
		const remote = buildRemoteOf(
			"m0",
			{},
			{ "dropped/a": "a1", "dropped/a-a2": "a2" },
		);
		const disk = buildFreshDisk();
		disk.tickets.set(7, "open");
		disk.drops = [
			ticketed("a1", 7, { at: NOW - 2 * DAY }),
			ticketed("a2", 7, { ref: "dropped/a-a2" }),
		];

		await land(remote, disk, { onMain: ["a1"] });

		expect(disk.closed).toEqual([]);
		expect(disk.tickets.get(7)).toBe("open");
		expect([...remote.dropped.keys()]).toEqual(["dropped/a-a2"]);
		expect(disk.log).toEqual(["settle a@a1"]);
		expect(disk.refreshed).toEqual([
			{ ticket: 7, sha: "a2", held: [{ ref: "dropped/a-a2", sha: "a2" }] },
		]);
	});

	it("finishes on rerun a settling a crash cut short after its decision, closing its ticket once and never dropping the member again", async () => {
		const remote = buildRemoteOf("m0", {}, { "dropped/a": "a1" });
		const disk = buildFreshDisk();
		disk.tickets.set(7, "open");
		disk.drops = [ticketed("a1", 7)];

		const first = await land(remote, disk, {
			onMain: ["a1"],
			fault: (call) => (call === "deleteRef" ? new Error("killed") : undefined),
		});

		expect(first.end).toEqual({
			kind: "exit",
			reason: "stopped on an error: killed",
		});
		expect(disk.drops.map((d) => [d.state, d.reapedAt])).toEqual([
			["settled", undefined],
		]);

		const second = await land(remote, disk);

		expect(second.end).toEqual(NO_QUEUE);
		expect(disk.closed).toEqual([{ ticket: 7, main: "m0" }]);
		expect(remote.dropped.size).toBe(0);
		expect(dropsOf(second.actions)).toEqual([]);
		expect(disk.drops.map((d) => [d.state, d.reapedAt])).toEqual([
			["settled", NOW],
		]);
	});

	it("records the ticket of a filing whose number a crash kept from the drop record, filing no second", async () => {
		const remote = buildRemoteOf("m0", {}, { "dropped/a": "a1" });
		const disk = buildFreshDisk();
		disk.drops = [buildDropped("a1")];

		await land(remote, disk);
		disk.drops = [buildDropped("a1")];
		await land(remote, disk);

		expect(disk.filed).toHaveLength(1);
		expect(disk.drops.map((d) => [d.state, d.ticket])).toEqual([
			["ticketed", 100],
		]);
	});

	it("reports a ticket that will not close, keeps its dropped ref, and closes it on the next run", async () => {
		const remote = buildRemoteOf("m0", {}, { "dropped/a": "a1" });
		const disk = buildFreshDisk();
		disk.tickets.set(7, "open");
		disk.drops = [ticketed("a1", 7)];

		const first = await land(remote, disk, {
			onMain: ["a1"],
			closeFault: () => new Error("gh: no such issue"),
		});

		expect(first.end).toEqual(NO_QUEUE);
		expect(first.said).toEqual([
			"fix ticket for dropped/a #7 not closed: gh: no such issue; left for the next run",
		]);
		expect(remote.dropped.has("dropped/a")).toBe(true);

		await land(remote, disk, { onMain: ["a1"] });

		expect(disk.closed).toEqual([{ ticket: 7, main: "m0" }]);
		expect(remote.dropped.size).toBe(0);
	});

	it("keeps a landed drop's dropped ref where the tickets its fix ticket blocks will not close again, and closes them and reaps it on the next run (#7353)", async () => {
		const remote = buildRemoteOf("m0", {}, { "dropped/a": "a1" });
		const disk = buildFreshDisk();
		disk.tickets.set(7, "open");
		disk.drops = [ticketed("a1", 7)];

		const first = await land(remote, disk, {
			onMain: ["a1"],
			citedFault: () => new Error("gh: HTTP 403"),
		});

		expect(first.said).toEqual([
			"fix ticket for dropped/a closed, but what it blocks not closed again: gh: HTTP 403; left for the next run",
		]);
		expect(disk.tickets.get(7)).toBe("closed");
		expect(remote.dropped.has("dropped/a")).toBe(true);

		const second = await land(remote, disk, { onMain: ["a1"] });

		expect(disk.citedClosed).toEqual([{ ticket: 7, main: "m0" }]);
		expect(second.said).toEqual(["closed #8 again"]);
		expect(remote.dropped.size).toBe(0);
	});

	it("stops on a transient fault closing again what a landed drop's fix ticket blocks, keeping its dropped ref (#7353)", async () => {
		const remote = buildRemoteOf("m0", {}, { "dropped/a": "a1" });
		const disk = buildFreshDisk();
		disk.tickets.set(7, "open");
		disk.drops = [ticketed("a1", 7)];

		const { end } = await land(remote, disk, {
			onMain: ["a1"],
			citedFault: () =>
				Object.assign(new Error("spawnSync gh EAGAIN"), { code: "EAGAIN" }),
		});

		expect(end).toEqual({
			kind: "exit",
			reason: "stopped on an error: spawnSync gh EAGAIN",
		});
		expect(remote.dropped.has("dropped/a")).toBe(true);
	});

	it("keeps a closed ticket's dropped ref where what it blocks will not close again, reaping it on the next run (#7353)", async () => {
		const remote = buildRemoteOf("m0", {}, { "dropped/a": "a1" });
		const disk = buildFreshDisk();
		disk.tickets.set(7, "closed");
		disk.drops = [ticketed("a1", 7)];

		const first = await land(remote, disk, {
			citedFault: () => new Error("gh: HTTP 403"),
		});

		expect(first.said).toEqual([
			"fix ticket for dropped/a closed, but what it blocks not closed again: gh: HTTP 403; left for the next run",
		]);
		expect(remote.dropped.has("dropped/a")).toBe(true);

		await land(remote, disk);

		expect(disk.citedClosed).toEqual([{ ticket: 7, main: null }]);
		expect(remote.dropped.size).toBe(0);
	});
});

describe("a crash after main moved", () => {
	it("logs the land rows of a batch main holds once on restart, then deletes its refs", async () => {
		const remote = buildRemoteOf("x1", {
			x: { sha: "x1", pushedAt: 1, onMain: true },
		});
		const disk = buildFreshDisk();
		disk.green.add("x1");
		disk.log = ["take x@x1"];
		seed(disk, {
			...redPathAtRest(),
			members: [{ name: "x", sha: "x1", pushedAt: 1 }],
			deferred: [],
			dropped: [],
			onto: "m0",
			integration: "x1",
			phase: "testing",
		});

		const { end, actions } = await land(remote, disk);

		expect(end).toEqual(NO_QUEUE);
		expect(kinds(actions)).toEqual([
			"record-landed",
			"delete-landed-ref",
			"exit",
		]);
		expect(disk.log).toEqual(["take x@x1", "land x@x1"]);
		expect(batchIn(disk)?.phase).toBe("landed");
	});
});

describe("a torn pipeline record (#4905)", () => {
	const waiting = () =>
		buildRemoteOf("m0", { a: { sha: "a1", pushedAt: 1, onMain: true } });

	it("moves the record aside before any write, says where, and runs as on an absent record", async () => {
		const disk = buildFreshDisk();
		disk.torn = true;
		const absent = await land(waiting(), buildFreshDisk());

		const { end, actions, said } = await land(waiting(), disk);

		expect(disk.recordCalls[0]).toBe("quarantine");
		expect(disk.recordCalls.filter((c) => c === "quarantine")).toHaveLength(1);
		expect(said.filter((l) => l.includes(TORN_ASIDE))).toEqual([
			`pipeline record torn, moved to ${TORN_ASIDE}; starting from an empty pipeline`,
		]);
		expect(actions).toEqual(absent.actions);
		expect(end).toEqual(absent.end);
		expect(said.slice(1)).toEqual(absent.said);
	});

	it("moves nothing aside and says nothing of the record where it is absent", async () => {
		const disk = buildFreshDisk();

		const { said } = await land(waiting(), disk);

		expect(disk.recordCalls).not.toContain("quarantine");
		expect(said).toEqual([]);
	});

	it("exits naming the failure, and never writes the record, where the move aside fails", async () => {
		const remote = waiting();
		const disk = buildFreshDisk();
		disk.torn = true;

		const { end, actions } = await land(remote, disk, {
			quarantineFault: () => new Error("EACCES: permission denied"),
		});

		expect(end).toEqual({
			kind: "exit",
			reason:
				"pipeline record torn and not moved aside: EACCES: permission denied",
		});
		expect(actions).toEqual([end]);
		expect(disk.recordCalls).toEqual(["quarantine"]);
		expect(remote.main).toBe("m0");
	});
});

describe("the reap", () => {
	const buildDropOf = (name: string, ticket: number): Drop => ({
		name,
		sha: `${name}1`,
		ref: `dropped/${name}`,
		onto: "m0",
		cause: { kind: "conflict", name, files: [`${name}.txt`] },
		at: NOW,
		ticket,
		...TICKETED,
	});

	it("reaps a dropped ref only the tracker's remote holds there, once its fix ticket closes or its member lands, and one origin holds on origin (#5629)", async () => {
		const remote = buildRemoteOf("m0", {}, { "dropped/c": "c1" });
		const disk = buildFreshDisk();
		disk.tickets.set(1, "closed");
		disk.tickets.set(2, "open");
		disk.tickets.set(3, "closed");
		disk.drops = [
			buildDropOf("a", 1),
			buildDropOf("b", 2),
			buildDropOf("c", 3),
		];

		const { end, actions, tracker } = await land(remote, disk, {
			onMain: ["b1"],
			trackerDropped: [
				{ ref: "dropped/a", sha: "a1", remote: "archive" },
				{ ref: "dropped/b", sha: "b1", remote: "archive" },
			],
		});

		expect(end).toEqual(NO_QUEUE);
		expect(actions.map(buildQueueActionLine)).toEqual(
			expect.arrayContaining([
				"settle-drop dropped/b@b1 on archive on main@m0, closing #2",
				"delete-dropped-ref dropped/a@a1 on archive",
				"delete-dropped-ref dropped/c@c1 on origin",
			]),
		);
		expect(tracker).toEqual([]);
		expect(remote.dropped.size).toBe(0);
		expect(disk.drops.map((d) => [d.ref, d.reapedAt])).toEqual([
			["dropped/a", NOW],
			["dropped/b", NOW],
			["dropped/c", NOW],
		]);
	});

	it("takes a standing drop whose dropped ref the tracker's remote holds as made, pushing it to origin never, and remakes one it lacks (#5539)", async () => {
		const remote = buildRemoteOf("m0");
		const disk = buildFreshDisk();
		disk.tickets.set(1, "open");
		disk.tickets.set(2, "open");
		disk.drops = [buildDropOf("a", 1), buildDropOf("b", 2)];

		const { end, actions } = await land(remote, disk, {
			trackerDropped: [{ ref: "dropped/a", sha: "a1", remote: "archive" }],
		});

		expect(end).toEqual(NO_QUEUE);
		expect(
			actions.flatMap((a) => (a.kind === "drop-member" ? [a.drop.ref] : [])),
		).toEqual(["dropped/b"]);
		expect([...remote.dropped]).toEqual([["dropped/b", "b1"]]);
	});

	it("deletes a dropped ref once its fix ticket closes, and keeps one whose ticket is open or unread", async () => {
		const remote = buildRemoteOf(
			"m0",
			{},
			{ "dropped/a": "a1", "dropped/b": "b1", "dropped/c": "c1" },
		);
		const disk = buildFreshDisk();
		disk.tickets.set(1, "closed");
		disk.tickets.set(2, "open");
		disk.drops = [
			buildDropOf("a", 1),
			buildDropOf("b", 2),
			buildDropOf("c", 3),
		];

		const { end, actions, said } = await land(remote, disk);

		expect(end).toEqual(NO_QUEUE);
		expect(actions).toContainEqual({
			kind: "delete-dropped-ref",
			drop: expect.objectContaining({ ref: "dropped/a", sha: "a1" }),
			remote: "origin",
		});
		expect(disk.citedClosed).toEqual([{ ticket: 1, main: null }]);
		expect(said).toEqual([
			"#3's state not read, dropped/c kept for a later run: no issue #3",
			"closed #2 again",
		]);
		expect([...remote.dropped.keys()]).toEqual(["dropped/b", "dropped/c"]);
		expect(disk.drops.map((d) => [d.ref, d.reapedAt])).toEqual([
			["dropped/a", NOW],
			["dropped/b", undefined],
			["dropped/c", undefined],
		]);
	});

	it("keeps a reaped drop's entry, neither reading its ticket nor dropping it again, until the queue log's retention passes", async () => {
		const remote = buildRemoteOf("m0", {}, {});
		const disk = buildFreshDisk();
		disk.drops = [
			{ ...buildDropOf("a", 1), reapedAt: NOW - 13 * DAY },
			{ ...buildDropOf("b", 2), reapedAt: NOW - 15 * DAY },
		];

		const { end, actions, said } = await land(remote, disk);

		expect(end).toEqual(NO_QUEUE);
		expect(kinds(actions)).toEqual(["exit"]);
		expect(said).toEqual([]);
		expect(remote.dropped.size).toBe(0);
		expect(disk.drops.map((d) => [d.ref, d.reapedAt])).toEqual([
			["dropped/a", NOW - 13 * DAY],
		]);
	});

	it("reaps a hand-closed drop's ref before stepping a batch in flight (#7335)", async () => {
		const remote = buildRemoteOf(
			"m0",
			{ x: { sha: "x1", pushedAt: 1, onMain: true } },
			{ "dropped/a": "a1" },
		);
		const disk = buildFreshDisk();
		disk.tickets.set(1, "closed");
		disk.drops = [buildDropOf("a", 1)];
		seed(disk, {
			...redPathAtRest(),
			members: [{ name: "x", sha: "x1", pushedAt: 1 }],
			deferred: [],
			dropped: [],
			onto: "m0",
			integration: "x1",
			phase: "testing",
		});

		const { actions } = await land(remote, disk);

		expect(kinds(actions)).toEqual([
			"delete-dropped-ref",
			"test-sha",
			"fast-forward-main",
			"delete-landed-ref",
			"exit",
		]);
		expect(remote.dropped.size).toBe(0);
		expect(disk.drops.map((d) => [d.ref, d.reapedAt])).toEqual([
			["dropped/a", NOW],
		]);
	});
});

describe("a dropped ref the drop record lost (#4498)", () => {
	it("gets its entry back with the ticket titled for it, and is reaped once that ticket closes", async () => {
		const remote = buildRemoteOf("m0", {}, { "dropped/a": "a1" });
		const disk = buildFreshDisk();
		disk.tickets.set(7, "open");
		disk.titled.set("a", 7);

		const first = await land(remote, disk);

		expect(kinds(first.actions)).toEqual(["adopt-dropped-ref", "exit"]);
		expect(disk.drops).toEqual([
			{
				name: "a",
				sha: "a1",
				ref: "dropped/a",
				onto: "m0",
				cause: { kind: "unrecorded", name: "a" },
				ticket: 7,
				at: NOW,
				...TICKETED,
			},
		]);
		expect(remote.dropped.has("dropped/a")).toBe(true);

		disk.tickets.set(7, "closed");
		const second = await land(remote, disk);

		expect(kinds(second.actions)).toEqual(["delete-dropped-ref", "exit"]);
		expect(remote.dropped.size).toBe(0);
		expect(disk.filed).toEqual([]);
	});

	it("files a ticket for one whose branch holds only a closed ticket, which may be an earlier drop's", async () => {
		const remote = buildRemoteOf("m0", {}, { "dropped/a": "a1" });
		const disk = buildFreshDisk();
		disk.tickets.set(7, "closed");
		disk.titled.set("a", 7);

		await land(remote, disk);

		expect(remote.dropped.has("dropped/a")).toBe(true);
		expect(disk.filed.map((f) => f.drop.sha)).toEqual(["a1"]);
		expect(disk.drops.map((d) => [d.ref, d.ticket, d.reapedAt])).toEqual([
			["dropped/a", 101, undefined],
		]);
	});

	it("files one ticket for a branch the tracker holds none for, across reruns that lose the record again, each of its dropped refs sharing it", async () => {
		const sha = "b".repeat(40);
		const ref = `dropped/a-${sha.slice(0, 9)}`;
		const remote = buildRemoteOf("m0", {}, { "dropped/a": "a1", [ref]: sha });
		const disk = buildFreshDisk();

		await land(remote, disk);
		disk.drops = [];
		await land(remote, disk);

		expect(disk.filed).toHaveLength(1);
		expect(disk.filed[0]?.held).toEqual(
			expect.arrayContaining([
				{ ref: "dropped/a", sha: "a1" },
				{ ref, sha },
			]),
		);
		expect(disk.drops.map((d) => [d.ref, d.ticket])).toEqual([
			["dropped/a", 100],
			[ref, 100],
		]);
	});

	it("settles one with no ticket whose sha main already holds: deleted, a settle row, none filed", async () => {
		const remote = buildRemoteOf("m0", {}, { "dropped/a": "a1" });
		const disk = buildFreshDisk();

		const { end, actions } = await land(remote, disk, { onMain: ["a1"] });

		expect(end).toEqual(NO_QUEUE);
		expect(kinds(actions)).toEqual(["adopt-dropped-ref", "exit"]);
		expect(remote.dropped.size).toBe(0);
		expect(disk.drops).toEqual([]);
		expect(disk.filed).toEqual([]);
		expect(disk.log).toEqual(["settle a@a1"]);
	});

	it("files nothing where the tracker cannot be searched, leaving the ref for the next run", async () => {
		const remote = buildRemoteOf("m0", {}, { "dropped/a": "a1" });
		const disk = buildFreshDisk();

		const { end, actions, said } = await land(remote, disk, {
			findFault: () => new Error("gh: search failed"),
		});

		expect(end).toEqual(NO_QUEUE);
		expect(kinds(actions)).toEqual(["adopt-dropped-ref", "exit"]);
		expect(said).toEqual([
			"fix ticket for dropped/a not searched: gh: search failed; left for the next run",
		]);
		expect(disk.drops).toEqual([]);
		expect(disk.filed).toEqual([]);
	});
});

describe("the red path", () => {
	const RedB = "scripts/b.test.ts";
	const buildRed = (...files: string[]): Verdict => ({ kind: "red", files });
	const Green: Verdict = { kind: "green", run: 1 };
	const redWhereHeld = (...names: string[]) =>
		redWhere(names.map((n) => [[n], `scripts/${n}.test.ts`]));
	const buildAbcRemote = () =>
		buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
			c: { sha: "c1", pushedAt: 3 },
		});
	const Abc = "merge(m0;a1,b1,c1)";

	it("lands a batch whose failing files pass on their rerun, isolating nothing", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});

		const { end, asked } = await land(remote, buildFreshDisk(), {
			verdict: (_, __, files) =>
				files.length === 0 ? buildRed("scripts/x.test.ts") : Green,
		});

		const integration = "merge(m0;a1,b1)";
		expect(end).toEqual(NO_QUEUE);
		expect(asked).toEqual([integration, `${integration}:scripts/x.test.ts`]);
		expect(remote.main).toBe(integration);
		expect(isoPlaced(remote)).toEqual([]);
	});

	it("lands a batch whose rerun passed with no CI run once a whole-suite rerun passes, where main takes only a sha a run passed (#5236)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();
		const integration = "merge(m0;a1,b1)";
		const verdict = (
			_: string,
			__: Remote,
			files: readonly string[],
			nth: number,
		): Verdict => {
			if (files.length > 0) return { kind: "green", named: 7 };
			return nth === 1 ? buildRed("scripts/x.test.ts") : Green;
		};

		const { end, asked } = await land(remote, disk, { verdict });

		expect(end).toEqual(NO_QUEUE);
		expect(asked).toEqual([
			integration,
			`${integration}:scripts/x.test.ts`,
			integration,
		]);
		expect(remote.main).toBe(integration);
		expect(isoPlaced(remote)).toEqual([]);
	});

	it("asks the whole-suite rerun after a files rerun green naming no CI run on the next start where the first reached no verdict (#5236)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();
		const integration = "merge(m0;a1,b1)";
		let started = 1;
		const verdict = (
			_: string,
			__: Remote,
			files: readonly string[],
			nth: number,
		): Verdict => {
			if (files.length > 0) return { kind: "green", named: 7 };
			if (started === 2) return Green;
			return nth === 1
				? buildRed("scripts/x.test.ts")
				: { kind: "unknown", reason: "no run" };
		};

		const first = await land(remote, disk, { verdict });
		expect(first.end).toEqual({
			kind: "exit",
			reason: "no verdict at merge(m0;: no run",
		});
		expect(remote.main).toBe("m0");
		started = 2;
		const again = await land(remote, disk, { verdict });

		expect(again.end).toEqual(NO_QUEUE);
		expect(again.asked).toEqual([integration]);
		expect(remote.main).toBe(integration);
	});

	it("takes a red whole-suite rerun after a files rerun green naming no CI run to the base check (#5236)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		const integration = "merge(m0;a1,b1)";

		const { asked } = await land(remote, buildFreshDisk(), {
			verdict: (sha, __, files) => {
				if (sha !== integration) return Green;
				return files.length > 0
					? { kind: "green", named: 7 }
					: buildRed("scripts/x.test.ts");
			},
		});

		expect(asked.slice(0, 4)).toEqual([
			integration,
			`${integration}:scripts/x.test.ts`,
			integration,
			"m0:scripts/x.test.ts",
		]);
	});

	it("takes a no-run red whole-suite rerun after a files rerun green naming no CI run to the base check on the files first red (#5236)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		const integration = "merge(m0;a1,b1)";

		const { asked } = await land(remote, buildFreshDisk(), {
			verdict: (sha, __, files, nth) => {
				if (sha !== integration) return Green;
				if (files.length > 0) return { kind: "green", named: 7 };
				return nth === 1
					? buildRed("scripts/x.test.ts")
					: { kind: "red", files: [], noRun: true };
			},
		});

		expect(asked.slice(0, 4)).toEqual([
			integration,
			`${integration}:scripts/x.test.ts`,
			integration,
			"m0:scripts/x.test.ts",
		]);
	});

	it("takes no rerun of a red its own run retried, going straight to the base check (#4545)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});

		const { asked } = await land(remote, buildFreshDisk(), {
			requiresRun: false,
			verdict: (sha) =>
				sha === "m0"
					? Green
					: { ...buildRed("scripts/x.test.ts"), retried: true },
		});

		const integration = "merge(m0;a1,b1)";
		expect(asked.slice(0, 2)).toEqual([integration, "m0:scripts/x.test.ts"]);
	});

	it("reads main green, running no base check, where main went green within the hour (#4564)", async () => {
		const remote = buildRemoteOf("m0", { a: { sha: "a1", pushedAt: 1 } });
		const disk = buildFreshDisk();
		disk.green.add("m0");
		disk.greenAt.set("m0", NOW - 10 * 60 * 1000);

		const { asked } = await land(remote, disk, {
			requiresRun: false,
			verdict: (sha) => (sha === "m0" ? Green : buildRed("scripts/x.test.ts")),
		});

		expect(asked).not.toContain("m0:scripts/x.test.ts");
		expect(remote.placed.has("iso-base")).toBe(false);
	});

	it("asks the base check where main went green over an hour ago (#4564)", async () => {
		const remote = buildRemoteOf("m0", { a: { sha: "a1", pushedAt: 1 } });
		const disk = buildFreshDisk();
		disk.green.add("m0");
		disk.greenAt.set("m0", NOW - 2 * 60 * 60 * 1000);

		const { asked } = await land(remote, disk, {
			requiresRun: false,
			verdict: (sha) => (sha === "m0" ? Green : buildRed("scripts/x.test.ts")),
		});

		expect(asked).toContain("m0:scripts/x.test.ts");
	});

	const buildFailing = (signature: string): Verdict => ({
		kind: "red",
		files: ["scripts/x.test.ts"],
		failures: [{ file: "scripts/x.test.ts", test: "t", signature }],
	});

	it("reads a failure main shares on another signature as the batch's own, isolating its members and filing no base-red ticket", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();

		const { actions } = await land(remote, disk, {
			requiresRun: false,
			verdict: (sha) => buildFailing(sha === "m0" ? "on main" : "in the batch"),
		});

		expect(kinds(actions)).toContain("start-isolation");
		expect(disk.baseRed).toEqual([]);
	});

	it("reads a repeat of main's failure, on its signature, as main's, filing the base-red ticket and isolating nothing", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();

		const { end, actions } = await land(remote, disk, {
			requiresRun: false,
			verdict: () => buildFailing("the same"),
		});

		expect(end.reason).toMatch(/^held: red only where main at m0 is too/);
		expect(kinds(actions)).not.toContain("start-isolation");
		expect(disk.baseRed).toEqual(["m0 scripts/x.test.ts"]);
		expect(remote.main).toBe("m0");
	});

	it("reads main's failure rerun in another temp dir as main's, filing the base-red ticket and dropping no member (#5727)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();
		const x = "scripts/x.test.ts";
		const buildRanIn = (repo: string): Verdict => ({
			kind: "red",
			files: [x],
			failures: parseFailingTests(
				[
					` FAIL  ${x} > the ledger > writes one line`,
					"AssertionError: expected [ { …(3) } ] to deeply equal [ { …(3) } ]",
					`+     "repo": "${repo}",`,
				].join("\n"),
			),
		});

		const { end, actions } = await land(remote, disk, {
			requiresRun: false,
			verdict: (sha) =>
				buildRanIn(sha === "m0" ? "ledger-SfFJ91" : "ledger-PU2kUQ"),
		});

		expect(end.reason).toMatch(/^held: red only where main at m0 is too/);
		expect(kinds(actions)).toContain("file-base-red");
		expect(kinds(actions)).not.toContain("start-isolation");
		expect(disk.drops).toEqual([]);
		expect(remote.main).toBe("m0");
	});

	it("says on a member dropped for a file main fails differently that main fails it too, and that main passes the rest (#5727)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();
		const [x, y] = ["scripts/x.test.ts", "scripts/y.test.ts"];
		const batchRed: Verdict = {
			kind: "red",
			files: [x, y],
			failures: [
				{ file: x, test: "t", signature: "in the batch" },
				{ file: y, test: "t", signature: "in the batch" },
			],
		};

		await land(remote, disk, {
			requiresRun: false,
			verdict: (sha) => {
				if (sha === "m0") return buildFailing("on main");
				return sha.includes("b1") ? batchRed : Green;
			},
		});

		const [filed] = disk.filed;
		expect(filed?.drop.cause).toMatchObject({
			kind: "red",
			name: "b",
			mainRed: [x],
		});
		const body = filed ? bodyOf(filed.drop, filed.held) : "";
		expect(body).not.toContain("which pass on `main` there");
		expect(body).toContain(
			`\`main\` fails these files too, but the tester read different failures there:\n- \`${x}\`\n\nThese pass on \`main\` there:\n- \`${y}\``,
		);
	});

	it.each(TESTERS)(
		"holds a batch red only where main is red too on a tester that %s, ledgering it never green, and lands the fix pushed after (#8014)",
		async (_, requiresRun) => {
			const remote = buildRemoteOf("m0", {
				a: { sha: "a1", pushedAt: 1 },
				b: { sha: "b1", pushedAt: 2 },
			});
			const disk = buildFreshDisk();
			const x = "scripts/x.test.ts";
			const verdict = (sha: string) =>
				sha.includes("f1") ? Green : buildRed(x);
			const held = {
				kind: "exit",
				reason: `held: red only where main at m0 is too, on ${x}, #90; retaken once a new ref waits or main moves`,
			};

			const first = await land(remote, disk, { requiresRun, verdict });
			const again = await land(remote, disk, { requiresRun, verdict });
			remote.refs.set("f", { sha: "f1", pushedAt: 3 });
			const fixed = await land(remote, disk, { requiresRun, verdict });

			expect(first.end).toEqual(held);
			expect(disk.baseRed).toEqual([`m0 ${x}`]);
			expect(first.said).toContain("base-red issue: filed #90");
			expect(kinds(first.actions)).toContain("hold");
			expect(kinds(first.actions)).not.toContain("start-isolation");
			expect(again.end).toEqual(held);
			expect(again.asked).toEqual([]);
			expect(disk.green.has("merge(m0;a1,b1)")).toBe(false);
			expect(taken(fixed.actions)).toEqual([["a@a1", "b@b1", "f@f1"]]);
			expect(fixed.end).toEqual(NO_QUEUE);
			expect(remote.main).toBe("merge(m0;a1,b1,f1)");
			expect(remote.refs.size).toBe(0);
		},
	);

	it("runs the base check at main anew on lander/iso-base, never taking the verdict main reached as a batch", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();
		disk.verdicts.set(verdictKey("m0", [], 1), Green);
		disk.verdicts.set(verdictKey("m0", ["scripts/x.test.ts"], 1), Green);
		const isoAtAsk: (string | undefined)[] = [];

		const { asked, beats } = await land(remote, disk, {
			requiresRun: false,
			verdict: (sha, r) => {
				if (sha === "m0") isoAtAsk.push(r.placed.get("iso-base"));
				return buildRed("scripts/x.test.ts");
			},
		});

		expect(asked).toContain("m0:scripts/x.test.ts");
		expect(isoAtAsk).toEqual(["m0"]);
		expect(beats).toContain(batchIn(disk)?.integration);
		expect(beats).not.toContain("m0");
		expect(batchIn(disk)?.bases).toContainEqual({
			sha: "m0",
			files: ["scripts/x.test.ts"],
			verdict: buildRed("scripts/x.test.ts"),
		});
	});

	it("asks each red batch's base check afresh, so a failure main gained since an earlier batch's check is never blamed on this one (#4501)", async () => {
		const remote = buildRemoteOf("m0", { a: { sha: "a1", pushedAt: 1 } });
		const disk = buildFreshDisk();
		const x = "scripts/x.test.ts";
		let turned = false;
		const verdict = (sha: string) =>
			sha === "m0" && !turned ? Green : buildRed(x);

		const first = await land(remote, disk, { requiresRun: false, verdict });
		turned = true;
		remote.refs.set("c", { sha: "c1", pushedAt: 2 });
		const second = await land(remote, disk, { requiresRun: false, verdict });

		expect(dropsOf(first.actions).map((d) => d.name)).toEqual(["a"]);
		expect(second.asked).toContain(`m0:${x}`);
		expect(dropsOf(second.actions)).toEqual([]);
		expect(disk.baseRed).toEqual([`m0 ${x}`]);
		expect(kinds(second.actions)).toContain("hold");
		expect(remote.main).toBe("m0");
	});

	it("drops the one culprit red alone twice, landing a ref pushed during the search beside it and the passers as a batch of their own (#4556)", async () => {
		const remote = buildAbcRemote();
		const disk = buildFreshDisk();
		const isos = ["merge(m0;a1)", "merge(m0;b1)", "merge(m0;c1)"];
		const base = redWhereHeld("b");

		const isIso = (key: string) => isos.some((iso) => key.startsWith(iso));

		const { end, actions, asked } = await land(remote, disk, {
			onAsk: (sha, r) => {
				if (isos.includes(sha)) r.refs.set("d", { sha: "d1", pushedAt: 9 });
			},
			gate: (key, ev) =>
				!isIso(key) || ev.filter((e) => e === "act take-batch").length > 1,
			verdict: (sha, r, files) => {
				if (isos.includes(sha) && !isoPlaced(r).some(([, x]) => x === sha))
					throw new Error(`${sha} asked at no placement alone`);
				const v = base(sha, r, files);
				if (sha !== Abc && sha !== "m0") return v;
				return buildRed(
					"scripts/x.test.ts",
					...(v.kind === "red" ? v.files : []),
				);
			},
		});

		expect(end).toEqual(NO_QUEUE);
		expect(taken(actions)).toEqual([
			["a@a1", "b@b1", "c@c1"],
			["d@d1"],
			["a@a1", "c@c1"],
		]);
		const drop = {
			name: "b",
			sha: "b1",
			ref: "dropped/b",
			onto: "m0",
			cause: {
				kind: "red",
				name: "b",
				files: [RedB],
				iso: "merge(m0;b1)",
			},
			ticket: null,
			at: NOW,
			...OPEN,
		};
		expect(dropsOf(actions)).toEqual([drop]);
		expect(disk.filed.map((f) => f.drop)).toEqual([drop]);
		expect(asked).toContain(`merge(m0;a1):${RedB}`);
		expect(asked.filter((a) => a === `merge(m0;b1):${RedB}`)).toHaveLength(2);
		expect(asked).not.toContain("merge(m0;a1):scripts/x.test.ts");
		expect(disk.baseRed[0]).toBe("m0 scripts/x.test.ts");
		expect(remote.main).toBe("merge(merge(m0;d1);a1,c1)");
		expect(remote.dropped).toEqual(new Map([["dropped/b", "b1"]]));
		expect(remote.refs.size).toBe(0);
		expect(disk.log).toContain("drop b@b1");
	});

	it("drops two culprits in one isolation and lands the one passer", async () => {
		const remote = buildAbcRemote();
		const disk = buildFreshDisk();

		const { end, actions } = await land(remote, disk, {
			verdict: redWhereHeld("b", "c"),
		});

		expect(end).toEqual(NO_QUEUE);
		expect(dropsOf(actions).map((d) => d.name)).toEqual(["b", "c"]);
		expect(disk.filed).toHaveLength(2);
		expect(taken(actions)).toEqual([["a@a1", "b@b1", "c@c1"], ["a@a1"]]);
		expect(remote.main).toBe("merge(m0;a1)");
	});

	it("keeps a member red alone once that passes its confirm, landing it with the other passer", async () => {
		const remote = buildAbcRemote();
		const disk = buildFreshDisk();
		const culprit = redWhereHeld("c");

		const { end, actions } = await land(remote, disk, {
			verdict: (sha, r, files, nth) =>
				sha === "merge(m0;b1)" && nth === 1
					? buildRed("scripts/c.test.ts")
					: culprit(sha, r, files),
		});

		expect(end).toEqual(NO_QUEUE);
		expect(dropsOf(actions).map((d) => d.name)).toEqual(["c"]);
		expect(taken(actions)).toEqual([
			["a@a1", "b@b1", "c@c1"],
			["a@a1", "b@b1"],
		]);
		expect(remote.main).toBe("merge(m0;a1,b1)");
	});

	it("settles a collision by landing members one at a time in push order, dropping only the one that brings the failure back", async () => {
		const remote = buildAbcRemote();
		const disk = buildFreshDisk();
		const collides = (sha: string) => sha.includes("a1") && sha.includes("b1");

		const { end, actions } = await land(remote, disk, {
			verdict: (sha) => (collides(sha) ? buildRed("scripts/y.test.ts") : Green),
		});

		expect(end).toEqual(NO_QUEUE);
		const step = "merge(merge(m0;a1);b1)";
		expect(dropsOf(actions)).toEqual([
			{
				name: "b",
				sha: "b1",
				ref: "dropped/b",
				onto: "merge(m0;a1)",
				cause: {
					kind: "collision",
					name: "b",
					files: ["scripts/y.test.ts"],
					step,
					after: ["a"],
				},
				ticket: null,
				at: NOW,
				...OPEN,
			},
		]);
		expect(taken(actions)).toEqual([["a@a1", "b@b1", "c@c1"]]);
		expect(remote.main).toBe("merge(merge(m0;a1);c1)");
		expect(disk.green.has("merge(m0;a1)")).toBe(true);
		expect(disk.green.has(step)).toBe(false);
		expect(remote.refs.size).toBe(0);
		expect(disk.log.filter((l) => !l.startsWith("take"))).toEqual([
			"land a@a1",
			"drop b@b1",
			"land c@c1",
		]);
	});

	it("records a serial step main already holds after a crash, landing it once and going on to the next", async () => {
		const remote = buildRemoteOf("merge(m0;a1)", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();
		disk.green.add("merge(m0;a1)");
		disk.log = ["take a@a1", "take b@b1"];
		seed(disk, {
			...redPathAtRest(),
			members: [
				{ name: "a", sha: "a1", pushedAt: 1 },
				{ name: "b", sha: "b1", pushedAt: 2 },
			],
			deferred: [],
			dropped: [],
			onto: "m0",
			integration: "merge(m0;a1,b1)",
			phase: "serial",
			ahead: [],
			blame: { files: ["scripts/y.test.ts"], base: [], members: ["a", "b"] },
			isolated: [],
			serial: {
				landed: [],
				step: { names: ["a"], sha: "merge(m0;a1)", onto: "m0" },
				width: 1,
				span: [],
			},
			hold: null,
		});

		const { end, actions, asked } = await land(remote, disk, {
			verdict: (sha) =>
				sha.includes("a1") && sha.includes("b1")
					? buildRed("scripts/y.test.ts")
					: Green,
		});

		expect(end).toEqual(NO_QUEUE);
		expect(actions[0]).toEqual({
			kind: "record-step",
			sha: "merge(m0;a1)",
			names: ["a"],
		});
		expect(asked).toEqual(["merge(merge(m0;a1);b1)", "merge(merge(m0;a1);b1)"]);
		expect(disk.log).toEqual([
			"take a@a1",
			"take b@b1",
			"land a@a1",
			"drop b@b1",
		]);
		expect(remote.main).toBe("merge(m0;a1)");
		expect(remote.refs.size).toBe(0);
	});

	it("takes a red naming no file through the whole suite: rerun, at main on lander/iso-suite-base, then each member alone on lander/iso-suite-<k>", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();
		disk.verdicts.set(verdictKey("m0", [], 1), Green);

		const { end, actions, asked } = await land(remote, disk, {
			verdict: (sha) =>
				sha.includes("a1") && sha.includes("b1") ? buildRed() : Green,
		});

		expect(end).toEqual(NO_QUEUE);
		expect(asked.filter((a) => a.includes(":"))).toEqual([]);
		const whole = "merge(m0;a1,b1)";
		expect(asked.slice(0, 5)).toEqual([
			whole,
			whole,
			"m0",
			"merge(m0;a1)",
			"merge(m0;b1)",
		]);
		expect(kinds(actions)).toContain("start-isolation");
		expect(isoPlaced(remote)).toEqual([
			["iso-base", "m0"],
			["iso-0", "merge(m0;a1)"],
			["iso-1", "merge(m0;b1)"],
		]);
		expect(dropsOf(actions).map((d) => d.cause.kind)).toEqual(["collision"]);
		expect(dropsOf(actions).map((d) => d.name)).toEqual(["b"]);
		expect(remote.main).toBe("merge(m0;a1)");
	});

	it("drops a member whose whole suite is red twice alone where the red named no file", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();

		const { end, actions } = await land(remote, disk, {
			verdict: (sha) => (sha.includes("b1") ? buildRed() : Green),
		});

		expect(end).toEqual(NO_QUEUE);
		expect(dropsOf(actions).map((d) => d.cause)).toEqual([
			{
				kind: "red",
				name: "b",
				files: [],
				iso: "merge(m0;b1)",
				mainRun: 1,
				unnamed: true,
			},
		]);
		expect(remote.main).toBe("merge(m0;a1)");
	});

	it("cites on a dropped member's fix ticket the CI runs red alone, main's run that passed the same files, and each failing test's error, cut to length (#4857)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();
		const error = `expected 1 to be 2 ${"x".repeat(400)}`;
		const Cut = 300;
		const aloneRuns: number[] = [];
		let run = 40;

		await land(remote, disk, {
			verdict: (sha) => {
				if (sha === "m0") return { kind: "green", named: 7 };
				if (!sha.includes("b1")) return Green;
				run++;
				if (sha === "merge(m0;b1)") aloneRuns.push(run);
				return {
					kind: "red",
					files: [RedB],
					run,
					failures: [
						{ file: RedB, test: "b > fails", message: error, signature: "s" },
						{ file: RedB, test: "b > names no error" },
					],
				};
			},
		});

		const [filed] = disk.filed;
		expect(aloneRuns).toHaveLength(2);
		expect(filed?.drop.cause).toEqual({
			kind: "red",
			name: "b",
			files: [RedB],
			iso: "merge(m0;b1)",
			runs: aloneRuns,
			mainRun: 7,
			failures: [
				{ file: RedB, test: "b > fails", message: error.slice(0, Cut) },
			],
		});
		const body = filed ? bodyOf(filed.drop, filed.held) : "";
		expect(body).toContain(
			`Its red CI runs: ${aloneRuns.join(", ")}. \`main\` passed those of them its tree holds in CI run 7.`,
		);
		expect(body).toContain(`${RedB} > b > fails\n  ${error.slice(0, Cut)}\n`);
		expect(body).not.toContain(error.slice(0, Cut + 1));
	});

	it("keeps on a member's drop the type-check errors its red named (#4800)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		const typecheck = ["b.js(1,1): error TS2304: Cannot find name 'c'."];
		const typed: Verdict = { kind: "red", files: [], typecheck };

		const { actions } = await land(remote, buildFreshDisk(), {
			verdict: (sha) => (sha.includes("b1") ? typed : Green),
		});

		expect(dropsOf(actions).map((d) => d.cause)).toEqual([
			{
				kind: "red",
				name: "b",
				files: [],
				iso: "merge(m0;b1)",
				typecheck,
				mainRun: 1,
				unnamed: true,
			},
		]);
	});

	it("ends a batch whose push run never appears, dropping the member whose tree alone fires none and landing the rest (#4571)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();
		const noRun: Verdict = { kind: "red", files: [], noRun: true };

		const { end, actions } = await land(remote, disk, {
			verdict: (sha) => (sha.includes("b1") ? noRun : Green),
		});

		expect(end).toEqual(NO_QUEUE);
		expect(dropsOf(actions).map((d) => d.cause)).toEqual([
			{
				kind: "red",
				name: "b",
				files: [],
				iso: "merge(m0;b1)",
				noRun: true,
				unnamed: true,
			},
		]);
		expect(remote.main).toBe("merge(m0;a1)");
	});

	it("drops a member whose tree fires no run though main went green within the hour, asking main afresh (#4571)", async () => {
		const remote = buildRemoteOf("m0", { a: { sha: "a1", pushedAt: 1 } });
		const disk = buildFreshDisk();
		disk.greenAt.set("m0", NOW - 10 * 60 * 1000);
		const noRun: Verdict = { kind: "red", files: [], noRun: true };

		const { actions, asked } = await land(remote, disk, {
			verdict: (sha) => (sha.includes("a1") ? noRun : Green),
		});

		expect(asked).toContain("m0");
		expect(dropsOf(actions).map((d) => d.name)).toEqual(["a"]);
	});

	it("isolates a no-run red where main is red on a run of its own, rather than holding (#4571)", async () => {
		const remote = buildRemoteOf("m0", { a: { sha: "a1", pushedAt: 1 } });
		const disk = buildFreshDisk();
		const lint: Verdict = { kind: "red", files: [], jobs: ["Lint and types"] };

		const { actions } = await land(remote, disk, {
			verdict: (sha) =>
				sha.includes("a1") ? { kind: "red", files: [], noRun: true } : lint,
		});

		expect(kinds(actions)).not.toContain("hold");
		expect(kinds(actions)).toContain("start-isolation");
		expect(dropsOf(actions).map((d) => d.name)).toEqual(["a"]);
	});

	it("holds a batch whose push run never appears where main fires none either, dropping no member (#4571)", async () => {
		const remote = buildRemoteOf("m0", { a: { sha: "a1", pushedAt: 1 } });
		const disk = buildFreshDisk();

		const { end, actions } = await land(remote, disk, {
			verdict: () => ({ kind: "red", files: [], noRun: true }),
		});

		expect(dropsOf(actions)).toEqual([]);
		expect(kinds(actions)).toContain("hold");
		expect(end.reason).toMatch(/^held: red only where main at m0 is too/);
		expect(remote.main).toBe("m0");
	});

	it("retakes a batch held where main fired no run either once the bound passes, with no new ref, and lands it once Actions fires runs again (#4572)", async () => {
		const remote = buildRemoteOf("m0", { a: { sha: "a1", pushedAt: 1 } });
		const disk = buildFreshDisk();
		const buildOutage = () =>
			({ kind: "red", files: [], noRun: true }) as Verdict;
		const Hour = 60 * 60 * 1000;

		await land(remote, disk, { verdict: buildOutage });
		const early = await land(remote, disk, {
			verdict: buildOutage,
			now: NOW + Hour / 2,
		});
		expect(early.asked).toEqual([]);
		expect(early.end.reason).toMatch(/^held: .*as no run fired at main/);

		const due = await land(remote, disk, { now: NOW + Hour });

		expect(kinds(due.actions)).toContain("take-batch");
		expect(due.asked).toContain("merge(m0;a1)");
		expect(dropsOf(due.actions)).toEqual([]);
		expect(remote.main).toBe("merge(m0;a1)");
	});

	it("asks main afresh on retaking a no-run hold, never its outage verdict, dropping a member whose tree alone still fires none (#4572)", async () => {
		const remote = buildRemoteOf("m0", { a: { sha: "a1", pushedAt: 1 } });
		const disk = buildFreshDisk();
		const noRun: Verdict = { kind: "red", files: [], noRun: true };

		await land(remote, disk, { verdict: () => noRun });
		const due = await land(remote, disk, {
			verdict: (sha) => (sha.includes("a1") ? noRun : Green),
			now: NOW + 60 * 60 * 1000,
		});

		expect(due.asked).toContain("m0");
		expect(due.asked).toContain("merge(m0;a1)");
		expect(kinds(due.actions)).not.toContain("hold");
		expect(dropsOf(due.actions).map((d) => d.name)).toEqual(["a"]);
	});

	it("holds a red naming no file whose every job main fails too, filing the base-red ticket for the whole suite", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
		});
		const disk = buildFreshDisk();
		const lint: Verdict = { kind: "red", files: [], jobs: ["Lint and types"] };

		const { end, asked } = await land(remote, disk, {
			verdict: (sha) =>
				sha === "m0"
					? { ...lint, jobs: ["Lint and types", "Document guards"] }
					: lint,
		});

		expect(end).toEqual({
			kind: "exit",
			reason:
				"held: red only where main at m0 is too, on the whole suite, naming no file, #90; retaken once a new ref waits or main moves",
		});
		expect(asked).toEqual(["merge(m0;a1)", "merge(m0;a1)", "m0"]);
		expect(disk.baseRed).toEqual(["m0 "]);
		expect(remote.main).toBe("m0");
	});

	it("resumes an isolation after a restart without merging or testing again what it ledgered", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();
		let pushes = 0;

		const first = await land(remote, disk, {
			verdict: redWhereHeld("b"),
			fault: (c) =>
				c === "ask iso" && ++pushes === 4 ? new Error("killed") : undefined,
		});
		const second = await land(remote, disk, { verdict: redWhereHeld("b") });

		expect(first.end).toEqual({
			kind: "exit",
			reason: "stopped on an error: killed",
		});
		expect(batchIn(disk)?.phase).not.toBe("merging");
		expect(kinds(second.actions)).not.toContain("merge-iso");
		expect(second.asked).toEqual([`merge(m0;b1):${RedB}`, "merge(m0;a1)"]);
		expect(dropsOf(second.actions).map((d) => d.name)).toEqual(["b"]);
		expect(remote.main).toBe("merge(m0;a1)");
	});

	it("never lands nor drops on an isolation member's unknown verdict, and asks only it again next run", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();
		const culprit = redWhereHeld("b");

		const first = await land(remote, disk, {
			verdict: (sha, r, files) =>
				sha === "merge(m0;a1)"
					? { kind: "unknown", reason: "no run" }
					: culprit(sha, r, files),
		});

		expect(first.end).toEqual({
			kind: "exit",
			reason: "no verdict at merge(m0;: no run",
		});
		expect(remote.main).toBe("m0");
		expect(disk.drops).toEqual([]);
		expect(remote.refs.size).toBe(2);
		const second = await land(remote, disk, { verdict: culprit });
		expect(second.asked).toEqual([
			`merge(m0;a1):${RedB}`,
			`merge(m0;b1):${RedB}`,
			"merge(m0;a1)",
		]);
		expect(remote.main).toBe("merge(m0;a1)");
	});

	it("retries an isolation member's transient no verdict with the batch kept", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();
		const culprit = redWhereHeld("b");

		const { end, actions, asked } = await land(remote, disk, {
			verdict: (sha, r, files, nth) =>
				sha === "merge(m0;b1)" && nth === 1
					? { kind: "unknown", reason: "slot shut", transient: true }
					: culprit(sha, r, files),
		});

		expect(end).toEqual(NO_QUEUE);
		expect(kinds(actions).filter((k) => k === "take-batch")).toHaveLength(2);
		expect(asked.filter((a) => a === `merge(m0;a1):${RedB}`)).toHaveLength(1);
		expect(dropsOf(actions).map((d) => d.name)).toEqual(["b"]);
	});

	it("tests isolation members at once on a parallel tester and one at a time on any other", async () => {
		const run = (parallel?: boolean) =>
			land(buildAbcRemote(), buildFreshDisk(), {
				verdict: redWhereHeld("b"),
				...(parallel === undefined ? {} : { parallel }),
			});

		expect((await run(true)).peak).toBe(3);
		expect((await run()).peak).toBe(1);
	});

	const pairGate = (key: string, events: readonly string[]) =>
		!/^merge\(m0;[abc]1\):/.test(key) ||
		events.filter((e) => e === `ask ${key}`).length === 2;

	it("asks each member's confirm beside its first run alone on a parallel tester, dropping the culprit on the pair (#4951)", async () => {
		const { end, actions, peak } = await land(
			buildAbcRemote(),
			buildFreshDisk(),
			{
				parallel: true,
				verdict: redWhereHeld("b"),
				gate: pairGate,
			},
		);

		expect(peak).toBe(6);
		expect(kinds(actions).filter((k) => /^(isolate|confirm)-/.test(k))).toEqual(
			["isolate-members", "confirm-members"],
		);
		expect(end).toEqual(NO_QUEUE);
		expect(dropsOf(actions).map((d) => d.name)).toEqual(["b"]);
	});

	it("never stops on a passer's confirm that reached no verdict (#4951)", async () => {
		const remote = buildAbcRemote();
		const culprit = redWhereHeld("b");

		const { end, actions } = await land(remote, buildFreshDisk(), {
			parallel: true,
			gate: pairGate,
			verdict: (sha, r, files, nth) =>
				sha === "merge(m0;a1)" && files.length > 0 && nth === 2
					? { kind: "unknown", reason: "no run" }
					: culprit(sha, r, files),
		});

		expect(end).toEqual(NO_QUEUE);
		expect(dropsOf(actions).map((d) => d.name)).toEqual(["b"]);
		expect(remote.main).toBe("merge(m0;a1,c1)");
	});

	it("never stops on a passer's confirm that reaches no verdict before its first run alone does, an exit waiting on a run in flight (#4951)", async () => {
		const remote = buildAbcRemote();
		const culprit = redWhereHeld("b");
		let confirmed = false;
		// guess, #4951
		let turns = 0;

		const { end, actions } = await land(remote, buildFreshDisk(), {
			parallel: true,
			gate: (key, events) => {
				if (!pairGate(key, events)) return false;
				if (!key.startsWith("merge(m0;a1):") || !confirmed) {
					confirmed ||= key.startsWith("merge(m0;a1):");
					return true;
				}
				return ++turns > 20;
			},
			verdict: (sha, r, files, nth) =>
				sha === "merge(m0;a1)" && files.length > 0 && nth === 2
					? { kind: "unknown", reason: "no run" }
					: culprit(sha, r, files),
		});

		expect(end).toEqual(NO_QUEUE);
		expect(dropsOf(actions).map((d) => d.name)).toEqual(["b"]);
		expect(remote.main).toBe("merge(m0;a1,c1)");
	});

	it("asks a whole-suite confirm only once its first run alone is red, as it reruns that run's failed jobs (#4951)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();
		disk.verdicts.set(verdictKey("m0", [], 1), Green);
		// guess, #4951
		let turns = 0;

		const { events } = await land(remote, disk, {
			parallel: true,
			verdict: (sha) => (sha.includes("b1") ? buildRed() : Green),
			gate: (key) => key !== "merge(m0;b1)" || ++turns > 20,
		});

		const b = events.filter((e) => e.endsWith(" merge(m0;b1)"));
		expect(b.slice(0, 3)).toEqual([
			"ask merge(m0;b1)",
			"verdict merge(m0;b1)",
			"ask merge(m0;b1)",
		]);
	});
});

describe("a push main refuses", () => {
	const Ruleset =
		"! [remote rejected] x -> main (push declined due to repository rule violations)";

	it("retakes a held lone lander-code ref with the ref that arrives after it, not alone again (#7134)", async () => {
		const remote = buildRemoteOf("m0", { own: { sha: "o1", pushedAt: 1 } });
		const disk = buildFreshDisk();
		const o = { landerCode: ["o1"], refuse: () => Ruleset };
		await land(remote, disk, o);
		remote.refs.set("a", { sha: "a1", pushedAt: 2 });

		const { actions, end } = await land(remote, disk, o);

		expect(taken(actions)).toEqual([["own@o1", "a@a1"]]);
		expect(end.reason).toMatch(/^held: /);
	});

	it("holds the batch naming the refusal, takes its sha off the green ledger, and never pushes it again", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1, onMain: true },
		});
		const disk = buildFreshDisk();
		let pushes = 0;
		const refuse = () => {
			pushes++;
			return Ruleset;
		};
		const held = {
			kind: "exit",
			reason: `held: the push of a1 to main was refused: ${Ruleset}; retaken once a new ref waits or main moves`,
		};

		const first = await land(remote, disk, { requiresRun: true, refuse });
		const again = await land(remote, disk, { requiresRun: true, refuse });

		expect(first.end).toEqual(held);
		expect(again.end).toEqual(held);
		expect(pushes).toBe(1);
		expect(disk.green.has("a1")).toBe(false);
		expect(batchIn(disk)?.hold).toEqual({
			kind: "refused",
			main: "m0",
			sha: "a1",
			reason: Ruleset,
		});
		expect(remote.main).toBe("m0");
		expect(remote.refs.size).toBe(1);
	});

	const Unreported = {
		rule: "required_status_checks",
		details: 'Required status check "Suite passed" is expected.',
	};
	const tipA = () =>
		buildRemoteOf("m0", { a: { sha: "a1", pushedAt: 1, onMain: true } });

	it("pushes the same tip again while main's ruleset awaits an unreported check, landing it once the check reports, its members never retaken (#6428)", async () => {
		const remote = tipA();
		const disk = buildFreshDisk();
		let pushes = 0;

		const { end, actions, pushed, said } = await land(remote, disk, {
			requiresRun: true,
			refuse: () => (++pushes <= 2 ? Ruleset : undefined),
			ruleFailures: (sha) => (sha === "a1" ? [Unreported] : null),
		});

		expect(pushed).toEqual(["a1", "a1", "a1"]);
		expect(remote.main).toBe("a1");
		expect(disk.refused.size).toBe(0);
		expect(kinds(actions).filter((k) => k === "take-batch")).toHaveLength(1);
		expect(disk.log.filter((l) => l.startsWith("take "))).toEqual([
			"take a@a1",
		]);
		expect(
			said.filter((l) => l.startsWith("main's ruleset awaits")),
		).toHaveLength(2);
		expect(end).toEqual(NO_QUEUE);
	});

	it("reads the rule-suite record once more where it is not yet written, retrying the tip when it then shows the check awaited (#6428)", async () => {
		const remote = tipA();
		const disk = buildFreshDisk();
		let pushes = 0;
		let reads = 0;

		await land(remote, disk, {
			requiresRun: true,
			refuse: () => (++pushes === 1 ? Ruleset : undefined),
			ruleFailures: () => (++reads === 1 ? null : [Unreported]),
		});

		expect(reads).toBe(2);
		expect(remote.main).toBe("a1");
		expect(disk.refused.size).toBe(0);
	});

	it.each([
		[
			"another rule failed beside the check",
			[Unreported, { rule: "deletion", details: "" }],
		],
		[
			"the check failed rather than went unreported",
			[
				{
					...Unreported,
					details: 'Required status check "Suite passed" is failing.',
				},
			],
		],
		["no record is written for the push", null],
	])("holds a tip as refused at once where %s (#6428)", async (_, fails) => {
		const remote = tipA();
		const disk = buildFreshDisk();

		const { pushed } = await land(remote, disk, {
			requiresRun: true,
			refuse: () => Ruleset,
			ruleFailures: () => fails,
		});

		expect(pushed).toEqual(["a1"]);
		expect(disk.refused.get("a1")).toBe(Ruleset);
	});

	it("holds a tip as refused at once, saying why, where its rule-suite record is unreadable (#6428)", async () => {
		const remote = tipA();
		const disk = buildFreshDisk();

		const { pushed, said } = await land(remote, disk, {
			requiresRun: true,
			refuse: () => Ruleset,
			ruleFailures: () => {
				throw new Error("HTTP 403: Upgrade to GitHub Pro");
			},
		});

		expect(pushed).toEqual(["a1"]);
		expect(disk.refused.get("a1")).toBe(Ruleset);
		expect(said).toContainEqual(
			expect.stringContaining("rule-suite record for a1 unread"),
		);
	});

	it("reads no rule-suite record where the refusal names no ruleset (#6428)", async () => {
		const remote = tipA();
		const disk = buildFreshDisk();
		let reads = 0;

		await land(remote, disk, {
			requiresRun: true,
			refuse: () =>
				"! [remote rejected] a1 -> main (protected branch hook declined)",
			ruleFailures: () => {
				reads++;
				return [Unreported];
			},
		});

		expect(reads).toBe(0);
	});

	it("holds a tip as refused once main's ruleset has awaited its check past the bound (#6428)", async () => {
		const remote = tipA();
		const disk = buildFreshDisk();

		const { end, waited } = await land(remote, disk, {
			requiresRun: true,
			refuse: () => Ruleset,
			ruleFailures: () => [Unreported],
			waitsAdvanceClock: true,
		});

		expect(waited).toBe(30 * 60 * 1000);
		expect(disk.refused.get("a1")).toBe(Ruleset);
		expect(batchIn(disk)?.hold).toMatchObject({ kind: "refused", sha: "a1" });
		expect(end).toMatchObject({ kind: "exit" });
	});

	it("takes a refused sha off the green ledger before anything else, where a crash left its batch unheld and main moved since (#4501)", async () => {
		const remote = buildRemoteOf("m1", {
			a: { sha: "a1", pushedAt: 1, onMain: true },
		});
		const disk = buildFreshDisk();
		disk.green.add("a1");
		disk.refused.set("a1", Ruleset);
		seed(disk, {
			...redPathAtRest(),
			members: [{ name: "a", sha: "a1", pushedAt: 1 }],
			deferred: [],
			dropped: [],
			onto: "m0",
			integration: "a1",
			phase: "testing",
		});

		const { end, actions, pushed } = await land(remote, disk);

		expect(kinds(actions)[0]).toBe("unledger");
		expect(disk.green.has("a1")).toBe(false);
		expect(pushed).toEqual(["merge(m1;a1)"]);
		expect(end).toEqual(NO_QUEUE);
	});

	it("lands a serial step whose member main refused before as a new commit, never its own sha (#4501)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2, onMain: true },
		});
		const disk = buildFreshDisk();
		disk.refused.set("b1", Ruleset);

		const { actions, pushed } = await land(remote, disk, {
			verdict: (sha) =>
				sha === "merge(m0;a1,b1)"
					? { kind: "red", files: ["y.ts"] }
					: { kind: "green", run: 1 },
		});

		expect(actions).toContainEqual(
			expect.objectContaining({ kind: "serial-land-step", fresh: true }),
		);
		expect(pushed).not.toContain("b1");
		expect(remote.main).toBe("merge(merge(m0;a1);b1)");
	});

	it("merges a lone member main refused as a new commit once retaken, pushing its own sha never again (#4501, the 5 Nov ea01c223e case)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1, onMain: true },
		});
		const disk = buildFreshDisk();
		const refuse = (sha: string) => (sha === "a1" ? Ruleset : undefined);

		const first = await land(remote, disk, { refuse });
		remote.main = "m1";
		const retaken = await land(remote, disk, { refuse });

		expect(first.pushed).toEqual(["a1"]);
		expect(disk.refused.get("a1")).toBe(Ruleset);
		expect(retaken.pushed).toEqual(["merge(m1;a1)"]);
		expect(retaken.end).toEqual(NO_QUEUE);
		expect(remote.main).toBe("merge(m1;a1)");
	});

	it("holds any batch whose landing sha main refused before, pushing it never again (#4501)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();
		disk.refused.set("merge(m0;a1,b1)", Ruleset);

		const { end, pushed, actions } = await land(remote, disk);

		expect(pushed).toEqual([]);
		expect(kinds(actions)).toContain("hold");
		expect(end.reason).toMatch(
			/^held: the push of merge\(m0; to main was refused/,
		);
		expect(disk.green.has("merge(m0;a1,b1)")).toBe(false);
	});

	it("holds a serial step main refuses, the members before it landed", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();
		const step = "merge(merge(m0;a1);b1)";

		const { end } = await land(remote, disk, {
			verdict: (sha) =>
				sha === "merge(m0;a1,b1)"
					? { kind: "red", files: ["y.ts"] }
					: { kind: "green", run: 1 },
			refuse: (sha) => (sha === step ? Ruleset : undefined),
		});

		expect(end.reason).toMatch(
			/^held: the push of merge\(mer to main was refused/,
		);
		expect(remote.main).toBe("merge(m0;a1)");
		expect(disk.green.has(step)).toBe(false);
		expect(batchIn(disk)?.hold).toMatchObject({
			main: "merge(m0;a1)",
			sha: step,
		});
		expect([...remote.refs.keys()]).toEqual(["b"]);
	});
});

describe("a serial step", () => {
	const remote = () =>
		buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
	const step = "merge(merge(m0;a1);b1)";
	const collision =
		(
			at: (
				sha: string,
				files: readonly string[],
				nth: number,
			) => Verdict | undefined,
		) =>
		(sha: string, _: Remote, files: readonly string[], nth: number): Verdict =>
			at(sha, files, nth) ??
			(sha === "merge(m0;a1,b1)"
				? { kind: "red", files: [Y] }
				: { kind: "green", run: 1 });

	it("lands a step red once that passes its confirm, dropping nothing", async () => {
		const r = remote();
		const disk = buildFreshDisk();

		const { end, actions, asked } = await land(r, disk, {
			verdict: collision((sha, _, nth) =>
				sha === step && nth === 1 ? { kind: "red", files: [Y] } : undefined,
			),
		});

		expect(end).toEqual(NO_QUEUE);
		expect(dropsOf(actions)).toEqual([]);
		expect(asked.filter((x) => x === step)).toHaveLength(2);
		expect(r.main).toBe(step);
	});

	it("never drops a step red twice on files the collision did not fail, batching the rest again", async () => {
		const r = remote();
		const disk = buildFreshDisk();

		const { actions } = await land(r, disk, {
			verdict: collision((sha, _, nth) =>
				sha === step && nth <= 2 ? { kind: "red", files: [Z] } : undefined,
			),
		});

		const retaken = actions.findIndex(
			(a, k) => k > 0 && a.kind === "take-batch",
		);
		expect(dropsOf(actions.slice(0, retaken))).toEqual([]);
		expect(actions.slice(0, retaken)).toContainEqual({
			kind: "rebatch-passers",
			ahead: ["b"],
		});
		expect(taken(actions)[1]).toEqual(["b@b1"]);
	});

	it.each(TESTERS)(
		"checks a step red twice elsewhere at its own main, and holds where main fails those files too, on a tester that %s (#8014)",
		async (_, requiresRun) => {
			const r = remote();
			const disk = buildFreshDisk();

			const { end, actions, asked } = await land(r, disk, {
				requiresRun,
				verdict: collision((sha, files) =>
					sha === step || (sha === "merge(m0;a1)" && files.includes(Z))
						? { kind: "red", files: [Z] }
						: undefined,
				),
			});

			expect(asked).toContain(`merge(m0;a1):${Z}`);
			expect(r.placed.get("iso-base")).toBe("merge(m0;a1)");
			expect(dropsOf(actions)).toEqual([]);
			expect(disk.baseRed).toContain(`merge(m0;a1) ${Z}`);
			expect(end.reason).toMatch(
				/^held: red only where main at merge\(m0; is too, on scripts\/z\.test\.ts, #90;/,
			);
			expect(r.main).toBe("merge(m0;a1)");
			expect(disk.green.has(step)).toBe(false);
		},
	);

	it.each([
		{
			label: "the step before its own",
			names: ["a", "b", "c", "d"],
			at: "merge(m0;a1,b1)",
			gone: "c",
			cancelled: [],
			landed: "merge(merge(m0;a1,b1);d1)",
		},
		{
			label: "its own step",
			names: ["a", "b", "c"],
			at: "merge(m0;a1,b1)",
			gone: "b",
			cancelled: ["merge(m0;a1,b1)"],
			landed: "merge(m0;a1,c1)",
		},
	])(
		"skips a member withdrawn while $label is under test, cancelling only its own step's run, landing the rest (#5318)",
		async ({ names, at, gone, cancelled, landed }) => {
			const members = names.map((n, k) => ({
				name: n,
				sha: `${n}1`,
				pushedAt: k + 1,
			}));
			const r = buildRemoteOf(
				"m0",
				Object.fromEntries(
					members.map((m) => [m.name, { sha: m.sha, pushedAt: m.pushedAt }]),
				),
			);
			const whole = mergeSha("m0", members);

			let turns = 0;
			const { end, actions, pushed, asked, events } = await land(
				r,
				buildFreshDisk(),
				{
					verdict: (sha) =>
						sha === whole
							? { kind: "red", files: [Y] }
							: { kind: "green", run: 1 },
					onAsk: (sha, rem) => {
						if (sha === at) rem.refs.delete(gone);
					},
					gate: (key) => key !== at || ++turns > 20,
				},
			);

			expect(end).toEqual(NO_QUEUE);
			expect(asked).toContain(at);
			expect(
				actions.flatMap((a) =>
					a.kind === "leave-withdrawn" ? [buildQueueActionLine(a)] : [],
				),
			).toEqual([
				`leave-withdrawn queue/${gone}@${gone}1: its queue ref is gone from the remote`,
			]);
			expect(
				events.flatMap((e) =>
					e.startsWith("cancel ") ? [e.split(" ")[1]] : [],
				),
			).toEqual(cancelled);
			expect(pushed.filter((sha) => sha.includes(`${gone}1`))).toEqual([]);
			expect(r.main).toBe(landed);
		},
	);

	it.each([
		["a batch's fast-forward", "merge(m0;a1,b1)", false, "merge(m0;a1)"],
		["a serial step", "merge(m0;a1,b1)", true, "merge(m0;a1,c1)"],
	])(
		"keeps main where it is when a member is withdrawn between the step's ref read and %s's push, then lands the rest (#5326)",
		async (_, at, serial, landed) => {
			const r = buildRemoteOf("m0", {
				a: { sha: "a1", pushedAt: 1 },
				b: { sha: "b1", pushedAt: 2 },
				...(serial ? { c: { sha: "c1", pushedAt: 3 } } : {}),
			});

			const disk = buildFreshDisk();
			const { end, actions, pushed, said } = await land(r, disk, {
				...(serial
					? {
							verdict: (sha: string) =>
								sha === "merge(m0;a1,b1,c1)"
									? { kind: "red" as const, files: [Y] }
									: { kind: "green" as const, run: 1 },
						}
					: {}),
				beforePush: (sha, rem) => {
					if (sha === at) rem.refs.delete("b");
				},
			});

			expect(end).toEqual(NO_QUEUE);
			expect(
				actions.some(
					(a) =>
						(a.kind === "fast-forward-main" || a.kind === "land-step") &&
						a.sha === at,
				),
			).toBe(true);
			expect(said.filter((l) => l.startsWith("main not moved"))).toEqual([
				`main not moved to ${at.slice(0, 9)}: queue/b moved or went since this step read the refs`,
			]);
			expect(
				actions.flatMap((a) =>
					a.kind === "leave-withdrawn" ? [buildQueueActionLine(a)] : [],
				),
			).toEqual([
				"leave-withdrawn queue/b@b1: its queue ref is gone from the remote",
			]);
			expect(pushed.filter((sha) => sha.includes("b1"))).toEqual([]);
			expect(disk.refused.size).toBe(0);
			expect(r.main).toBe(landed);
		},
	);

	it("leases each queue ref at the sha the step read, so a member pushed again before the push lands on the step after (#5326)", async () => {
		const r = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		let pushes = 0;
		const disk = buildFreshDisk();

		const { pushed, said } = await land(r, disk, {
			beforePush: (_, rem) => {
				if (++pushes === 1) rem.refs.set("b", { sha: "b2", pushedAt: 3 });
			},
		});

		expect(said.filter((l) => l.startsWith("main not moved"))).toHaveLength(1);
		expect(pushed).toEqual(["merge(m0;a1,b1)", "merge(merge(m0;a1,b1);b2)"]);
		expect(disk.refused.size).toBe(0);
		expect(r.main).toBe("merge(merge(m0;a1,b1);b2)");
	});
});

describe("a red batch whose passers interact (#7257)", () => {
	const R = "scripts/r.test.ts";
	const names = ["a", "b", "c", "d", "e", "f", "g", "h"];
	const buildEightRemote = () =>
		buildRemoteOf(
			"m0",
			Object.fromEntries(
				names.map((n, k) => [n, { sha: `${n}1`, pushedAt: k + 1 }]),
			),
		);
	const wholeRuns = (asked: readonly string[]) =>
		asked.filter((a) => !a.includes(":"));
	const stepsOf = (actions: QueueAction[]) =>
		actions.flatMap((a) =>
			a.kind === "serial-land-step" ? [a.members.map((m) => m.name)] : [],
		);
	const isolations = (actions: QueueAction[]) =>
		kinds(actions).filter((k) => k === "start-isolation").length;
	const Whole = "merge(m0;a1,b1,c1,d1,e1,f1,g1,h1)";

	it("drops the red-alone member and the second of an interacting pair, bisecting the passers in 7 whole runs where re-batching took 9 and a second isolation, going on with the rest once the drops explain every blamed file", async () => {
		const r = buildEightRemote();
		const disk = buildFreshDisk();

		const { end, actions, asked } = await land(r, disk, {
			verdict: redWhere([
				[["c"], R],
				[["b", "f"], Y],
			]),
		});

		expect(end).toEqual(NO_QUEUE);
		expect(dropsOf(actions).map((d) => d.name)).toEqual(["c", "f"]);
		expect(kinds(actions).filter((k) => k === "start-isolation")).toHaveLength(
			1,
		);
		expect(stepsOf(actions)).toEqual([
			["a", "b", "d", "e"],
			["f", "g", "h"],
			["f", "g"],
			["f"],
			["g", "h"],
		]);
		expect(kinds(actions)).not.toContain("rebatch-passers");
		expect(wholeRuns(asked)).toEqual([
			"merge(m0;a1,b1,c1,d1,e1,f1,g1,h1)",
			"merge(m0;a1,b1,d1,e1)",
			"merge(merge(m0;a1,b1,d1,e1);f1,g1,h1)",
			"merge(merge(m0;a1,b1,d1,e1);f1,g1)",
			"merge(merge(m0;a1,b1,d1,e1);f1)",
			"merge(merge(m0;a1,b1,d1,e1);f1)",
			"merge(merge(m0;a1,b1,d1,e1);g1,h1)",
		]);
		expect(r.main).toBe("merge(merge(m0;a1,b1,d1,e1);g1,h1)");
		expect([...r.refs.keys()]).toEqual([]);
	});

	it("goes on with the serial search after a collision leaves a blamed file unexplained, dropping both pairs in one isolation and 9 whole runs where re-batching took 8 and a second isolation", async () => {
		const r = buildEightRemote();
		const disk = buildFreshDisk();

		const { end, actions, asked } = await land(r, disk, {
			verdict: redWhere([
				[["c"], R],
				[["b", "f"], Y],
				[["d", "h"], Z],
			]),
		});

		expect(end).toEqual(NO_QUEUE);
		expect(dropsOf(actions).map((d) => d.name)).toEqual(["c", "f", "h"]);
		expect(isolations(actions)).toBe(1);
		expect(kinds(actions)).not.toContain("rebatch-passers");
		expect(stepsOf(actions)).toEqual([
			["a", "b", "d", "e"],
			["f", "g", "h"],
			["f", "g"],
			["f"],
			["g"],
			["h"],
		]);
		expect(wholeRuns(asked)).toEqual([
			Whole,
			"merge(m0;a1,b1,d1,e1)",
			"merge(merge(m0;a1,b1,d1,e1);f1,g1,h1)",
			"merge(merge(m0;a1,b1,d1,e1);f1,g1)",
			"merge(merge(m0;a1,b1,d1,e1);f1)",
			"merge(merge(m0;a1,b1,d1,e1);f1)",
			"merge(merge(m0;a1,b1,d1,e1);g1)",
			"merge(merge(merge(m0;a1,b1,d1,e1);g1);h1)",
			"merge(merge(merge(m0;a1,b1,d1,e1);g1);h1)",
		]);
		expect(r.main).toBe("merge(merge(m0;a1,b1,d1,e1);g1)");
	});

	it("bisects the passers where the batch's red named no file and the dropped member's own red named one", async () => {
		const r = buildEightRemote();
		const disk = buildFreshDisk();
		const verdict = (
			sha: string,
			_: Remote,
			files: readonly string[],
		): Verdict => {
			if (sha.includes("b1") && sha.includes("f1"))
				return { kind: "red", files: [], typecheck: ["scripts/f.js"] };
			return sha.includes("c1") && (files.length === 0 || files.includes(R))
				? { kind: "red", files: [R] }
				: { kind: "green", run: 1 };
		};

		const { end, actions } = await land(r, disk, { verdict });

		expect(end).toEqual(NO_QUEUE);
		expect(dropsOf(actions).map((d) => d.name)).toEqual(["c", "f"]);
		expect(actions).toContainEqual({
			kind: "start-serial",
			blame: {
				files: [],
				base: [],
				members: ["a", "b", "d", "e", "f", "g", "h"],
			},
		});
		expect(kinds(actions)).not.toContain("rebatch-passers");
		expect(stepsOf(actions)).toEqual([
			["a", "b", "d", "e"],
			["f", "g", "h"],
			["f", "g"],
			["f"],
			["g", "h"],
		]);
		expect(r.main).toBe("merge(merge(m0;a1,b1,d1,e1);g1,h1)");
	});

	it.each([
		{
			label: "one flake",
			flaky: ["merge(m0;a1,b1,c1,d1)"],
			steps: [
				["a", "b", "c", "d"],
				["a", "b"],
				["c", "d"],
				["e", "f"],
				["g", "h"],
			],
		},
		{
			label: "a flake at each of two depths",
			flaky: ["merge(m0;a1,b1,c1,d1)", "merge(m0;a1,b1)"],
			steps: [
				["a", "b", "c", "d"],
				["a", "b"],
				["a"],
				["b"],
				["c", "d", "e"],
				["f", "g", "h"],
			],
		},
	])(
		"goes back to half the members left once the span a flake narrowed has landed green: $label",
		async ({ flaky, steps }) => {
			const r = buildEightRemote();

			const { end, actions, asked } = await land(r, buildFreshDisk(), {
				verdict: (sha, _, __, nth) =>
					sha === Whole || (flaky.includes(sha) && nth === 1)
						? { kind: "red", files: [Y] }
						: { kind: "green", run: 1 },
			});

			expect(end).toEqual(NO_QUEUE);
			expect(dropsOf(actions)).toEqual([]);
			expect(stepsOf(actions)).toEqual(steps);
			expect(wholeRuns(asked)).toHaveLength(steps.length + 1);
			expect(r.main).toBe(asked.at(-1));
		},
	);

	it("resumes a search a restart caught with a two-member step on main but unrecorded, recording both", async () => {
		const at = "merge(m0;a1,b1)";
		const remote = buildRemoteOf(at, {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
			c: { sha: "c1", pushedAt: 3 },
		});
		const disk = buildFreshDisk();
		disk.green.add(at);
		disk.log = ["take a@a1", "take b@b1", "take c@c1"];
		seed(disk, {
			...redPathAtRest(),
			members: [
				{ name: "a", sha: "a1", pushedAt: 1 },
				{ name: "b", sha: "b1", pushedAt: 2 },
				{ name: "c", sha: "c1", pushedAt: 3 },
			],
			deferred: [],
			dropped: [],
			onto: "m0",
			integration: "merge(m0;a1,b1,c1)",
			phase: "serial",
			ahead: [],
			blame: { files: [Y], base: [], members: ["a", "b", "c"] },
			isolated: [],
			serial: {
				landed: [],
				step: { names: ["a", "b"], sha: at, onto: "m0" },
				width: 2,
				span: [],
			},
			hold: null,
		});

		const { end, actions } = await land(remote, disk, {
			verdict: () => ({ kind: "green", run: 1 }),
		});

		expect(end).toEqual(NO_QUEUE);
		expect(actions[0]).toEqual({
			kind: "record-step",
			sha: at,
			names: ["a", "b"],
		});
		expect(stepsOf(actions)).toEqual([["c"]]);
		expect(disk.log.filter((l) => l.startsWith("land"))).toEqual([
			"land a@a1",
			"land b@b1",
			"land c@c1",
		]);
		expect(remote.main).toBe(`merge(${at};c1)`);
	});

	it("re-batches the passers in one whole run where the dropped member's own red covers every blamed file", async () => {
		const r = buildEightRemote();
		const disk = buildFreshDisk();

		const { end, actions, asked } = await land(r, disk, {
			verdict: redWhere([[["c"], R]]),
		});

		expect(end).toEqual(NO_QUEUE);
		expect(dropsOf(actions).map((d) => d.name)).toEqual(["c"]);
		expect(kinds(actions)).not.toContain("start-serial");
		expect(actions).toContainEqual({
			kind: "rebatch-passers",
			ahead: ["a", "b", "d", "e", "f", "g", "h"],
		});
		expect(wholeRuns(asked)).toEqual([
			"merge(m0;a1,b1,c1,d1,e1,f1,g1,h1)",
			"merge(m0;a1,b1,d1,e1,f1,g1,h1)",
		]);
		expect(r.main).toBe("merge(m0;a1,b1,d1,e1,f1,g1,h1)");
	});
});

describe("paths this machine does not take", () => {
	it("exits where another lander holds the lock, touching nothing", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1, onMain: true },
		});

		const { end, asked } = await land(remote, buildFreshDisk(), {
			acquired: false,
		});

		expect(end).toEqual({
			kind: "exit",
			reason: "another lander holds the lock",
		});
		expect(asked).toEqual([]);
		expect(remote.main).toBe("m0");
	});
});

describe("the pipeline (#4556)", () => {
	const RedA = "scripts/a.test.ts";
	const A = "merge(m0;a1)";
	const B = `merge(${A};b1)`;
	const redWhereA = (sha: string): Verdict =>
		sha.includes("a1")
			? { kind: "red", files: [RedA] }
			: { kind: "green", run: 1 };
	const pushB = (sha: string, r: Remote) => {
		if (sha.includes("a1") && !r.refs.has("b"))
			r.refs.set("b", { sha: "b1", pushedAt: 2 });
	};
	const at = (events: readonly string[], e: string) => {
		const k = events.indexOf(e);
		if (k < 0) throw new Error(`no event ${e} in ${events.join(" | ")}`);
		return k;
	};

	it("merges a ref pushed while a batch is under test onto that batch's tip, and starts its run before that batch's verdict", async () => {
		const remote = buildRemoteOf("m0", { a: { sha: "a1", pushedAt: 1 } });
		const disk = buildFreshDisk();

		const { end, actions, events } = await land(remote, disk, {
			parallel: true,
			onAsk: pushB,
			gate: (key, ev) => key !== A || ev.includes(`ask ${B}`),
		});

		expect(end).toEqual(NO_QUEUE);
		expect(taken(actions)).toEqual([["a@a1"], ["b@b1"]]);
		const second = actions.find(
			(a) => a.kind === "take-batch" && a.batch.members[0]?.name === "b",
		);
		expect(second).toMatchObject({ batch: { onto: A, slot: 1 } });
		expect(at(events, `ask ${B}`)).toBeLessThan(at(events, `verdict ${A}`));
		expect(remote.main).toBe(B);
		expect(disk.pipeline?.depth).toBe(3);
	});

	describe("a follower's member conflicting with the batch under test (#4841)", () => {
		const C = `merge(${A};c1)`;
		const conflictWithA =
			(remote: Remote) =>
			(onto: string, members: readonly Member[], fresh?: boolean) =>
				onto.includes("a1") && members.some((m) => m.name === "b")
					? ({ kind: "conflict", name: "b", files: ["b.txt"] } as const)
					: fakeMerge(remote, onto, members, fresh);

		it("keeps the head's ended verdict before taking another step, landing it ahead of a follower's merge (#7005)", async () => {
			const remote = buildRemoteOf("m0", { a: { sha: "a1", pushedAt: 1 } });
			const disk = buildFreshDisk();

			const { end, actions } = await land(remote, disk, {
				parallel: true,
				onAsk: (sha, r) => {
					if (sha === A) r.refs.set("b", { sha: "b1", pushedAt: 2 });
				},
				merge: conflictWithA(remote),
				gate: (key, ev) =>
					key !== A || ev.filter((e) => e === "act take-batch").length > 1,
			});

			expect(end).toEqual(NO_QUEUE);
			expect(kinds(actions).slice(0, 5)).toEqual([
				"take-batch",
				"merge-members",
				"test-sha",
				"take-batch",
				"fast-forward-main",
			]);
			expect(kinds(actions)).not.toContain("defer-member");
			expect(dropsOf(actions).map((d) => [d.name, d.onto])).toEqual([["b", A]]);
		});

		it("holds the deferred member untaken, through a later take, while the tip it was taken onto is in the line", async () => {
			const remote = buildRemoteOf("m0", { a: { sha: "a1", pushedAt: 1 } });
			const disk = buildFreshDisk();
			disk.pipeline = {
				line: [],
				search: null,
				depth: 3,
				owedAhead: [],
				deferredFirst: [],
			};
			const merge = conflictWithA(remote);

			const { end, actions } = await land(remote, disk, {
				parallel: true,
				onAsk: (sha, r) => {
					if (sha === A) r.refs.set("b", { sha: "b1", pushedAt: 2 });
				},
				merge: (onto, members, fresh) => {
					if (onto === "m0" && members[0]?.name === "b")
						remote.refs.set("c", { sha: "c1", pushedAt: 3 });
					return merge(onto, members, fresh);
				},
				gate: (key, ev) => key !== A || ev.includes(`ask ${C}`),
			});

			expect(end).toEqual(NO_QUEUE);
			expect(taken(actions)).toEqual([["a@a1"], ["b@b1"], ["c@c1"], ["b@b1"]]);
			expect(actions.filter((a) => a.kind === "defer-member")).toHaveLength(1);
			expect(dropsOf(actions).map((d) => d.name)).toEqual(["b"]);
			expect(remote.main).toBe(C);
		});
	});

	it("holds a green batch behind one still under test, moving main to each tip in queue order", async () => {
		const remote = buildRemoteOf("m0", { a: { sha: "a1", pushedAt: 1 } });
		const disk = buildFreshDisk();

		const { pushed, events } = await land(remote, disk, {
			parallel: true,
			onAsk: pushB,
			gate: (key, ev) => key !== A || ev.includes(`verdict ${B}`),
		});

		expect(at(events, `verdict ${B}`)).toBeLessThan(at(events, `verdict ${A}`));
		expect(pushed).toEqual([A, B]);
		expect(at(events, `main ${A}`)).toBeGreaterThan(at(events, `verdict ${A}`));
		expect(remote.main).toBe(B);
	});

	it("cancels and rebuilds on main what follows a red batch, its run started before the red one's isolation ends; and drops the window to one on the red, widening it on each landing", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			c: { sha: "c1", pushedAt: 1 },
		});
		const disk = buildFreshDisk();
		const Ac = "merge(m0;a1,c1)";
		const stale = `merge(${Ac};b1)`;
		const rebuilt = "merge(m0;b1)";
		const isoA = `${A}:${RedA}`;

		const { end, actions, events, depths, beats } = await land(remote, disk, {
			parallel: true,
			verdict: redWhereA,
			onAsk: pushB,
			gate: (key, ev) => {
				if (key === Ac) return ev.includes(`ask ${stale}`);
				if (key === stale)
					return ev.some((e) => e.startsWith(`cancel ${stale}`));
				if (key === isoA) return ev.includes(`ask ${rebuilt}`);
				return true;
			},
		});

		expect(end).toEqual(NO_QUEUE);
		expect(kinds(actions)).toContain("detach");
		expect(events).toContain(`cancel ${stale} at batch-1`);
		expect(at(events, `ask ${rebuilt}`)).toBeLessThan(
			at(events, `verdict ${isoA}`),
		);
		expect(dropsOf(actions).map((d) => d.name)).toEqual(["a"]);
		expect(taken(actions)).toEqual([["a@a1", "c@c1"], ["b@b1"], ["c@c1"]]);
		expect(remote.main).toBe(`merge(${rebuilt};c1)`);
		expect(depths).toEqual([2, 1, 2, 3]);
		expect(beats.lastIndexOf(Ac)).toBeGreaterThan(beats.indexOf(rebuilt));
		expect(beats.slice(beats.indexOf(Ac), beats.lastIndexOf(Ac))).not.toContain(
			null,
		);
	});

	const C = "merge(m0;c1)";
	const besideSearch = (main: string, green: boolean) => {
		const remote = buildRemoteOf(main, {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
			c: { sha: "c1", pushedAt: 3 },
		});
		const disk = buildFreshDisk();
		disk.pipeline = {
			line: [
				{
					...redPathAtRest(),
					slot: 1,
					members: [{ name: "c", sha: "c1", pushedAt: 3 }],
					deferred: [],
					dropped: [],
					onto: "m0",
					integration: C,
					phase: "testing",
				},
			],
			search: {
				...redPathAtRest(),
				slot: 0,
				members: [
					{ name: "a", sha: "a1", pushedAt: 1 },
					{ name: "b", sha: "b1", pushedAt: 2 },
				],
				deferred: [],
				dropped: [],
				onto: "m0",
				integration: "merge(m0;a1,b1)",
				phase: "isolating",
				blame: { files: [RedA], base: [], members: ["a", "b"] },
				isolated: [],
			},
			depth: 1,
			owedAhead: [],
			deferredFirst: [],
		};
		if (green)
			disk.verdicts.set(verdictKey(C, [], 1), { kind: "green", run: 1 });
		return land(remote, disk, { verdict: redWhereA });
	};

	it("lands a green batch in line before the next isolation merge of a red batch's search (#7164)", async () => {
		const { actions, pushed } = await besideSearch("m0", true);

		expect(kinds(actions).slice(0, 3)).toEqual([
			"fast-forward-main",
			"delete-landed-ref",
			"merge-iso",
		]);
		expect(pushed[0]).toBe(C);
	});

	it("takes a red batch's isolation merge ahead of a batch in line still awaiting its verdict (#7164)", async () => {
		const { actions } = await besideSearch("m0", false);

		expect(kinds(actions)[0]).toBe("merge-iso");
	});

	it("records a green batch in line that main already carries before the next isolation merge (#7164)", async () => {
		const { actions } = await besideSearch(C, true);

		expect(kinds(actions).slice(0, 2)).toEqual([
			"record-landed",
			"delete-landed-ref",
		]);
	});

	it("cancels a follower's run on a restart that finds its head red, though this run never asked it", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();
		const buildBatch = (name: string, slot: number, onto: string): Batch => ({
			...redPathAtRest(),
			slot,
			members: [{ name, sha: `${name}1`, pushedAt: slot + 1 }],
			deferred: [],
			dropped: [],
			onto,
			integration: `merge(${onto};${name}1)`,
			phase: "testing",
		});
		disk.pipeline = {
			line: [buildBatch("a", 0, "m0"), buildBatch("b", 1, A)],
			search: null,
			depth: 2,
			owedAhead: [],
			deferredFirst: [],
		};
		disk.verdicts.set(verdictKey(A, [], 1), { kind: "red", files: [RedA] });

		const { end, actions, events } = await land(remote, disk, {
			parallel: true,
			verdict: redWhereA,
			runs: [{ at: "batch-1", sha: B }],
		});

		expect(end).toEqual(NO_QUEUE);
		expect(events).toContain(`cancel ${B} at batch-1`);
		expect(dropsOf(actions).map((d) => d.name)).toEqual(["a"]);
		expect(remote.main).toBe("merge(m0;b1)");
	});

	it("keeps the window on a head whose push to main is refused, a refusal saying nothing of the batches", async () => {
		const remote = buildRemoteOf("m0", { a: { sha: "a1", pushedAt: 1 } });
		const disk = buildFreshDisk();

		const { actions, depths } = await land(remote, disk, {
			parallel: true,
			refuse: (sha) => (sha === A ? "a gate" : undefined),
		});

		expect(kinds(actions)).toContain("detach");
		expect(depths).not.toContain(1);
	});

	it("holds a follower's lone member deferred against the head until the head settles, landing the head on its green (#4839)", async () => {
		const remote = buildRemoteOf("m0", { a: { sha: "a1", pushedAt: 1 } });
		const disk = buildFreshDisk();
		const merge = (onto: string, members: readonly Member[]): MergeResult =>
			members.some((m) => m.name === "b") && onto.includes("a1")
				? { kind: "conflict", name: "b", files: ["b.txt"] }
				: fakeMerge(remote, onto, members);

		const { end, actions, pushed } = await land(remote, disk, {
			parallel: true,
			onAsk: pushB,
			merge,
			gate: (key, ev) => key !== A || ev.includes("act defer-member"),
		});

		expect(end).toEqual(NO_QUEUE);
		expect(
			actions.filter((a) => a.kind === "defer-member").map((a) => a.name),
		).toEqual(["b"]);
		expect(taken(actions)).toEqual([["a@a1"], ["b@b1"], ["b@b1"]]);
		expect(pushed).toEqual([A]);
		expect(dropsOf(actions)).toMatchObject([{ name: "b", onto: A }]);
	});

	it("defers every member of a follower its own gates refuse onto the head's tip in one merge pass, merging none alone again (#7080)", async () => {
		const remote = buildRemoteOf("m0", { a: { sha: "a1", pushedAt: 1 } });
		const disk = buildFreshDisk();

		const { actions } = await land(remote, disk, {
			parallel: true,
			onAsk: (sha, r) => {
				if (sha !== A || r.refs.has("b")) return;
				r.refs.set("b", { sha: "b1", pushedAt: 2, refusedOnto: A });
				r.refs.set("c", { sha: "c1", pushedAt: 3, refusedOnto: A });
			},
			gate: (key, ev) => key !== A || ev.includes("act defer-member"),
		});

		const follower = actions.slice(
			0,
			kinds(actions).indexOf("fast-forward-main"),
		);
		expect(
			follower.flatMap((a) =>
				a.kind === "merge-members" && a.onto === A
					? [a.members.map((m) => m.name)]
					: [],
			),
		).toEqual([["b", "c"]]);
		expect(kinds(actions)).not.toContain("merge-alone");
		expect(
			follower.filter((a) => a.kind === "defer-member").map((a) => a.name),
		).toEqual(["b"]);
	});

	it("takes a deferred member onto the same base again once its ref moves (#4839)", async () => {
		const remote = buildRemoteOf("m0", { a: { sha: "a1", pushedAt: 1 } });
		const disk = buildFreshDisk();
		const merge = (onto: string, members: readonly Member[]): MergeResult =>
			members.some((m) => m.name === "b") && onto.includes("a1")
				? { kind: "conflict", name: "b", files: ["b.txt"] }
				: fakeMerge(remote, onto, members);

		const { actions } = await land(remote, disk, {
			parallel: true,
			onAsk: pushB,
			merge,
			gate: (key, ev) => {
				const b = remote.refs.get("b");
				if (b?.sha === "b1" && ev.includes("act defer-member"))
					remote.refs.set("b", { ...b, sha: "b2" });
				return (
					key !== A || ev.filter((e) => e === "act defer-member").length > 1
				);
			},
		});

		expect(taken(actions).slice(0, 3)).toEqual([["a@a1"], ["b@b1"], ["b@b2"]]);
		expect(
			actions.flatMap((a) => (a.kind === "defer-member" ? [a.sha] : [])),
		).toEqual(["b1", "b2"]);
	});

	it("takes a ref behind one batch at a time where the tester is not parallel", async () => {
		const remote = buildRemoteOf("m0", { a: { sha: "a1", pushedAt: 1 } });
		const disk = buildFreshDisk();

		const { actions, events } = await land(remote, disk, { onAsk: pushB });

		const second = actions.find(
			(a) => a.kind === "take-batch" && a.batch.members[0]?.name === "b",
		);
		expect(second).toMatchObject({ batch: { onto: A } });
		expect(at(events, `ask merge(${A};b1)`)).toBeGreaterThan(
			at(events, `main ${A}`),
		);
	});

	it("takes a re-batched search's passers ahead of a ref that waits beside them", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			c: { sha: "c1", pushedAt: 3 },
			d: { sha: "d1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();
		seedRequeued(disk, [
			{ name: "a", sha: "a1", pushedAt: 1 },
			{ name: "c", sha: "c1", pushedAt: 3 },
		]);

		const { actions } = await land(remote, disk);

		expect(taken(actions)).toEqual([["a@a1", "c@c1"], ["d@d1"]]);
	});

	it("takes a lander-code ref ahead of a re-batched search's passers, which keep their place after it (#7134)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			c: { sha: "c1", pushedAt: 3 },
			d: { sha: "d1", pushedAt: 2 },
			own: { sha: "o1", pushedAt: 4 },
		});
		const disk = buildFreshDisk();
		seedRequeued(disk, [
			{ name: "a", sha: "a1", pushedAt: 1 },
			{ name: "c", sha: "c1", pushedAt: 3 },
		]);

		const { actions } = await land(remote, disk, { landerCode: ["o1"] });

		expect(taken(actions)).toEqual([["own@o1"], ["a@a1", "c@c1"], ["d@d1"]]);
	});

	it("keeps a re-batched search's passers next when the lander-code ref that jumped them goes red, as they keep their place after it when it lands (#7153)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			c: { sha: "c1", pushedAt: 3 },
			d: { sha: "d1", pushedAt: 2 },
			own: { sha: "o1", pushedAt: 4 },
		});
		const disk = buildFreshDisk();
		seedRequeued(disk, [
			{ name: "a", sha: "a1", pushedAt: 1 },
			{ name: "c", sha: "c1", pushedAt: 3 },
		]);

		const { actions } = await land(remote, disk, {
			landerCode: ["o1"],
			verdict: (sha) =>
				sha.includes("o1")
					? { kind: "red", files: ["scripts/x.test.ts"] }
					: { kind: "green", run: 1, cleared: [] },
		});

		expect(taken(actions)).toEqual([["own@o1"], ["a@a1", "c@c1"], ["d@d1"]]);
	});

	it("keeps a re-batched search's passers next when the push of the lander-code ref that jumped them is refused, as they keep their place after it when it lands (#7153)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			c: { sha: "c1", pushedAt: 3 },
			d: { sha: "d1", pushedAt: 2 },
			own: { sha: "o1", pushedAt: 4 },
		});
		const disk = buildFreshDisk();
		seedRequeued(disk, [
			{ name: "a", sha: "a1", pushedAt: 1 },
			{ name: "c", sha: "c1", pushedAt: 3 },
		]);

		const { actions } = await land(remote, disk, {
			landerCode: ["o1"],
			refuse: (sha) => (sha.includes("o1") ? "refused" : undefined),
		});

		expect(taken(actions).slice(0, 2)).toEqual([["own@o1"], ["a@a1", "c@c1"]]);
	});

	it("keeps the place of a passer its own red search holds at a take, taking its next push ahead of a ref that waited beside it, as it takes a re-batched search's passers ahead of a ref that waits beside them (#7232)", async () => {
		const remote = buildRemoteOf("m0", {
			own: { sha: "o1", pushedAt: 1 },
			a: { sha: "a1", pushedAt: 2 },
			d: { sha: "d1", pushedAt: 3 },
		});
		const disk = buildFreshDisk();
		seedRequeued(disk, [
			{ name: "own", sha: "o1", pushedAt: 1 },
			{ name: "a", sha: "a1", pushedAt: 2 },
		]);

		const { actions } = await land(remote, disk, {
			parallel: true,
			landerCode: ["o1"],
			verdict: (sha) =>
				sha.includes("o1")
					? { kind: "red", files: ["scripts/x.test.ts"] }
					: { kind: "green", run: 1, cleared: [] },
			gate: (key, ev) =>
				!key.startsWith("merge(m0;o1):") || ev.includes("ask merge(m0;a1)"),
			onAsk: (sha, r) => {
				if (sha === "merge(m0;a1)")
					r.refs.set("own", { sha: "o2", pushedAt: 4 });
			},
		});

		expect(taken(actions)).toEqual([
			["own@o1"],
			["a@a1"],
			["own@o2"],
			["d@d1"],
		]);
	});

	it("takes a passer pushed again after going red in the batch it was taken into beside a ref that waits, in push order, where it takes a re-batched search's passers ahead of a ref that waits beside them (#7232)", async () => {
		const remote = buildRemoteOf("m0", {
			p: { sha: "p1", pushedAt: 1 },
			d: { sha: "d1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();
		seedRequeued(disk, [{ name: "p", sha: "p1", pushedAt: 1 }]);

		const { actions } = await land(remote, disk, {
			verdict: (sha) =>
				sha.includes("p1")
					? { kind: "red", files: ["scripts/x.test.ts"] }
					: { kind: "green", run: 1, cleared: [] },
			onAsk: (sha, r) => {
				if (sha === "m0") r.refs.set("p", { sha: "p2", pushedAt: 3 });
			},
		});

		expect(taken(actions)).toEqual([["p@p1"], ["d@d1", "p@p2"]]);
	});
});

describe("a base holding gating guard-registry faults (#4807)", () => {
	const Row =
		"findings: scripts/guard-branch.sh — the guard or a library its digest hashes changed since";
	const staleUnlessFixed =
		(remote: Remote) =>
		(onto: string, ms: readonly Member[], fresh?: boolean): MergeResult =>
			ms.some((m) => m.name === "fix")
				? fakeMerge(remote, onto, ms, fresh)
				: {
						kind: "stale-base",
						name: ms.at(-1)?.name ?? "",
						sha: mergeSha(onto, ms),
						onto,
						rows: [Row],
					};

	it("ends the run saying main is stale and must be re-anchored first, dropping no member", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();

		const { end, pushed } = await land(remote, disk, {
			merge: staleUnlessFixed(remote),
		});

		expect(end.reason).toBe(
			`held: main is stale: main at m0 holds 1 gating guard-registry fault(s), so no batch onto it lands; main must be re-anchored first: ${Row}`,
		);
		expect(disk.drops).toEqual([]);
		expect(pushed).toEqual([]);
		expect(remote.main).toBe("m0");
		expect([...remote.refs.keys()]).toEqual(["a", "b"]);
	});

	it("isolates a red batch onto the stale main, its members merged alone taken as merged, so the re-anchor still lands", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			fix: { sha: "f1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();
		const failing = "scripts/a.test.ts";

		const { end, actions } = await land(remote, disk, {
			merge: staleUnlessFixed(remote),
			verdict: (sha, _r, files) =>
				sha.includes("a1") && (files.length === 0 || files.includes(failing))
					? { kind: "red", files: [failing] }
					: { kind: "green", run: 1, cleared: [] },
		});

		expect(end).toEqual(NO_QUEUE);
		expect(dropsOf(actions).map((d) => d.name)).toEqual(["a"]);
		expect(remote.main).toContain("f1");
	});

	it("retakes a held batch's member at the tip a later push of the re-anchor moved it to, and lands it (#5436)", async () => {
		const remote = buildRemoteOf("m0", { a: { sha: "a1", pushedAt: 1 } });
		const disk = buildFreshDisk();
		const staleUntilA2 = (
			onto: string,
			ms: readonly Member[],
			fresh?: boolean,
		): MergeResult =>
			ms.some((m) => m.sha === "a2")
				? fakeMerge(remote, onto, ms, fresh)
				: {
						kind: "stale-base",
						name: ms.at(-1)?.name ?? "",
						sha: mergeSha(onto, ms),
						onto,
						rows: [Row],
					};
		const o: Options = {
			merge: staleUntilA2,
			verdict: () => ({ kind: "green", run: 1, cleared: [] }),
		};

		const held = await land(remote, disk, o);
		expect(held.end.reason).toMatch(/^held: main is stale/);
		expect(batchIn(disk)?.members).toEqual([
			{ name: "a", sha: "a1", pushedAt: 1 },
		]);

		remote.refs.set("a", { sha: "a2", pushedAt: 2 });
		const { end, actions } = await land(remote, disk, o);

		expect(end).toEqual(NO_QUEUE);
		expect(
			actions.flatMap((a) =>
				a.kind === "retake-member" ? [buildQueueActionLine(a)] : [],
			),
		).toEqual([
			"retake-member queue/a@a2: moved past its snapshot a1 before its batch merged",
		]);
		expect(remote.main).toContain("a2");
		expect(remote.refs.size).toBe(0);
	});

	it("takes a ref waiting outside a stale-base batch into it, so the re-anchor that ref carries lands, where with none waiting it ends the run saying main is stale (#5681)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			fix: { sha: "f1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();
		seed(disk, {
			...redPathAtRest(),
			members: [{ name: "a", sha: "a1", pushedAt: 1 }],
			deferred: [],
			dropped: [],
			onto: "m0",
			integration: null,
			phase: "merging",
		});

		const { end, actions } = await land(remote, disk, {
			merge: staleUnlessFixed(remote),
			verdict: () => ({ kind: "green", run: 1, cleared: [] }),
		});

		expect(end).toEqual(NO_QUEUE);
		expect(
			actions.flatMap((a) =>
				a.kind === "take-waiting" ? [buildQueueActionLine(a)] : [],
			),
		).toEqual([
			"take-waiting queue/fix@f1: the batch's base is stale, and a waiting ref may carry the re-anchor",
		]);
		expect(disk.drops).toEqual([]);
		expect(remote.main).toContain("f1");
		expect(remote.main).toContain("a1");
		expect(remote.refs.size).toBe(0);
	});

	it("leaves a held search's members at their held tips out of a stale-base batch, so only a ref pushed since is taken (#5681)", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			h: { sha: "h1", pushedAt: 2 },
		});
		const disk = buildFreshDisk();
		const at = {
			...redPathAtRest(),
			deferred: [],
			dropped: [],
			onto: "m0",
		};
		disk.pipeline = {
			line: [
				{
					...at,
					slot: 0,
					members: [{ name: "a", sha: "a1", pushedAt: 1 }],
					integration: null,
					phase: "merging",
				},
			],
			search: {
				...at,
				slot: 1,
				members: [{ name: "h", sha: "h1", pushedAt: 2 }],
				integration: "merge(m0;h1)",
				phase: "held",
				hold: { kind: "base", main: "m0", files: [], ticket: 7 },
			},
			depth: 2,
			owedAhead: [],
			deferredFirst: [],
		};

		const { end, actions } = await land(remote, disk, {
			merge: staleUnlessFixed(remote),
		});

		expect(end.reason).toMatch(/^held: main is stale/);
		expect(kinds(actions)).not.toContain("take-waiting");
		expect(disk.pipeline?.line[0]?.members).toEqual([
			{ name: "a", sha: "a1", pushedAt: 1 },
		]);
	});

	it("lands the batch once a ref carrying the re-anchor waits beside the rest", async () => {
		const remote = buildRemoteOf("m0", {
			a: { sha: "a1", pushedAt: 1 },
			b: { sha: "b1", pushedAt: 2 },
			fix: { sha: "f1", pushedAt: 3 },
		});
		const disk = buildFreshDisk();

		const { end } = await land(remote, disk, {
			merge: staleUnlessFixed(remote),
			verdict: () => ({ kind: "green", run: 1, cleared: [] }),
		});

		expect(end).toEqual(NO_QUEUE);
		expect(disk.drops).toEqual([]);
		expect(remote.refs.size).toBe(0);
	});
});
