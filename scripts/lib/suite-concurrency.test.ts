// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { freshSandbox } from "./arbiter-testkit.ts";
import {
	denyOf,
	injectRulesOf,
	latchAfterOf,
	preludeOf,
	skipOf,
} from "./decision-testkit.ts";
import { readFullLaunchPlain } from "./full-launch-plain.js";
import {
	buildToolCall,
	runCore,
	splitCheckout,
	writeHostConfig,
} from "./guard-core-testkit.ts";
import { fakeKitContext } from "./kit-context-fake.ts";
import { chargeMb } from "./launch-charge.js";
import { markersDir } from "./marker-root.js";
import type { PartAdmission, PartPeak } from "./part-suite-peak.js";
import { readRuleText } from "./rule-text.js";
import { WHOLE_SUITE_WORKERS } from "./suite-bounded.js";
import type { Verdict } from "./suite-concurrency.js";
import { decide } from "./suite-concurrency.js";
import { EARLYOOM_FLOOR_MB, rungMb, suiteRungMb } from "./suite-ladder.js";
import type { ClimbScope } from "./suite-queue.js";
import { decide as judgeTimeout } from "./test-timeout.js";
import { fakeTreePorts } from "./tree-ports-fake.ts";
import { ensureProof } from "./verdict-probe.js";
import { WHOLE_SLOT_BOUND } from "./whole-slot-bound-fixture.ts";
import type { WindowsRead } from "./windows-memory.js";

const gateOf = (v: Verdict | null | undefined) =>
	v && "gate" in v ? v.gate : undefined;
type Plain = { plain: boolean } | { fault: string };

const TSC5_PEAK_MB = chargeMb({ kind: "tsc", major: 5 });

interface Weight {
	resolvedFiles: number | null;
	wholeSlot: boolean;
}

const namedFiles = (n: number) =>
	Array.from({ length: n }, (_, i) => `scripts/f${i}.test.ts`).join(" ");

const NEIGHBOURS_AT_CAP = 1;

const NEIGHBOURS_PAST_LADDER = 3;

const ROOMY_MB = 20_000;

const EXEMPTED = "warn";

const wholeRung = (running: number) =>
	suiteRungMb((running + 1) * WHOLE_SUITE_WORKERS);
const ladder1 = () => wholeRung(0);
const ladder2 = () => wholeRung(1);
const ladder3 = () => wholeRung(2);
const between = (lo: number, hi: number) => Math.floor((lo + hi) / 2);
const inBand2 = () => between(ladder1(), ladder2());
const inBand3 = () => between(ladder2(), ladder3());

const LADDER_LATCHES: Record<string, string> = {
	"suite-tree-dirty": "",
	"memory-figure": "",
};

let logs: string[];
let pkg: Record<string, string> | null;
let pkgAt: Record<string, Record<string, string>>;
let runners: string[];
let asked: string[][];

beforeEach(() => {
	logs = [];
	pkg = null;
	pkgAt = {};
	runners = [];
	asked = [];
});

interface Over {
	mb?: number | null;
	totalMb?: number | null;
	ps?: string | null;
	climb?: Partial<Record<ClimbScope, number>>;
	declaredTest?: string | null;
	proven?: boolean;
	modules?: string[];
	told?: string[];
	latches?: Record<string, string>;
	plain?: Plain;
	carriedOf?: (pid: number | null) => Weight | null;
	gateSeats?: {
		count: number;
		part: number;
		under: (pid: number | null) => boolean;
		unread: string | null;
	};
	launchWeight?: Weight | null;
	runCapMb?: number;
	memoryJudged?: boolean;
	windows?: WindowsRead;
	tscPeakMb?: number;
	tscPeaks?: Record<string, number>;
	partPeak?: (run: {
		kind: "named" | "touched";
		files: number;
	}) => { peak: PartPeak | null } | { why: string };
	tripwire?: { cause: "tripped" | "journal-unread"; why?: string } | null;
	noteAdmission?: (admission: PartAdmission) => void;
}

function harness(over: Over) {
	const tree = fakeTreePorts(
		pkg === null ? {} : { "package.json": JSON.stringify({ scripts: pkg }) },
	);
	return fakeKitContext({
		...tree,
		cwd: "/repo",
		moduleOn: (m: string) => (over.modules ?? []).includes(m),
		log: (what: string, detail?: string) =>
			logs.push(detail ? `${what}\t${detail}` : what),
		told: (id: string) => (over.told ?? []).includes(id),
		readLatch: (name: string) => (over.latches ?? LADDER_LATCHES)[name] ?? null,
		availableMb: () => (over.mb === undefined ? ROOMY_MB : over.mb),
		totalMb: () => over.totalMb ?? null,
		windowsMemory: () => over.windows ?? { state: "absent" },
		climbMb: (scope: ClimbScope) => over.climb?.[scope] ?? 0,
		tscLaunchPeakMb: (dir: string) =>
			over.tscPeaks?.[dir] ?? over.tscPeakMb ?? TSC5_PEAK_MB,
		psRows: () => {
			const text = over.ps === undefined ? psWith(0) : over.ps;
			return text
				? text.split("\n").map((args) => ({ pid: null, args }))
				: null;
		},
		carriedOf: over.carriedOf ?? (() => null),
		gateSeats: () =>
			over.gateSeats ?? { count: 0, part: 0, under: () => false, unread: null },
		launchWeight: over.launchWeight ?? null,
		...(over.runCapMb === undefined ? {} : { runCapMb: over.runCapMb }),
		memoryJudged: over.memoryJudged,
		partPeak: over.partPeak ?? (() => ({ peak: null })),
		tripwire: () => over.tripwire ?? null,
		...(over.noteAdmission ? { noteAdmission: over.noteAdmission } : {}),
		runners: () => runners,
		declaredTest: () =>
			over.declaredTest === undefined ? null : over.declaredTest,
		testProven: () => over.proven ?? true,
		isLiveRead: () => false,
		fullLaunchPlain: (argv: string[]) => {
			asked.push(argv);
			return over.plain ?? { plain: false };
		},
		isDir: (dir: string) => Object.hasOwn(pkgAt, dir),
		readAt: (file: string) => {
			if (file === "/repo/package.json") return tree.read("package.json");
			const at = pkgAt[path.dirname(file)];
			return at
				? { state: "read" as const, data: JSON.stringify({ scripts: at }) }
				: { state: "absent" as const };
		},
		tree: () => tree,
	});
}

const textOf = (v: Verdict | null | undefined) =>
	denyOf(v) ?? preludeOf(v) ?? "";

const outcome = (v: Verdict | null | undefined) => {
	if (v && "deny" in v) return "deny";
	return preludeOf(v) ? "warn" : "allow";
};

const handed = (v: Verdict | null | undefined) =>
	(injectRulesOf(v) ?? []).filter((id) => !(skipOf(v) ?? []).includes(id));

const readRecords = () => logs.join("\n");

const psListing = (args: string[]) => `${args.join("\n")}\n`;

const psWith = (n: number, watchers = 0) =>
	psListing([
		"bash -l",
		"sh -c NODE_OPTIONS=--max-old-space-size=2048 vitest run",
		"node /r/node_modules/.bin/vitest-not-vitest run",
		...Array.from({ length: n }, () => "node /r/node_modules/.bin/vitest run"),
		// An open watcher: `npm run test:watch` is `vitest` with no subcommand,
		// so its runner line ends at the binary (mantahostels#1927).
		...Array.from(
			{ length: watchers },
			() => "node /r/node_modules/.bin/vitest",
		),
	]);

const judge = (
	command: string,
	mb: number | null,
	ps: string | null,
	over: Over = {},
) => {
	const verdict = decide(command, harness({ mb, ps, ...over }));
	return { verdict, text: textOf(verdict) };
};

const failOpen = (command: string) => judge(command, null, psWith(0));

const gated = (command: string, mb: number, suites = 0, watchers = 0) =>
	gatedOn(command, mb, psWith(suites, watchers));

const queued = (command: string) =>
	command.startsWith("npm ") && !command.split(" ").includes("--")
		? `${command} -- --queue`
		: `${command} --queue`;

const WHOLE = "npm run test -- --changed";
const FG = ", in the foreground with the Bash tool's `timeout: 15000`";
const OPENER = `(?:Run instead|Run the command with this launch in place of its own)(?:${FG})?: `;

const gatedOn = (command: string, mb: number, ps: string | null) =>
	judge(command, mb, ps);

const expectFixFirst = (command: string, reason: string) => {
	const first = reason.split("\n")[0];
	const launch =
		first.match(new RegExp(`^${OPENER}(.+?)(?: --)? --queue$`)) ??
		first.match(
			/, then re-run(?: the command with this launch in place of its own)? — a watcher never finishes, so no queue takes it: (.+)$/,
		) ??
		first.match(
			new RegExp(
				`^${OPENER}(?:[A-Za-z_]\\w*=\\S* )*node \\S*queue-run\\.js -- (.+)$`,
			),
		);
	expect(launch, `first line for ${command}: ${first}`).toBeTruthy();
	expect(command.replace(" --queue", ""), first).toContain(launch?.[1]);
};

const fixChecked = (v: Verdict | null, command: string) => {
	const deny = denyOf(v);
	if (deny !== undefined) expectFixFirst(command, deny);
	return outcome(v);
};

const gatedVerdict = (command: string, mb: number, suites = 0, watchers = 0) =>
	fixChecked(gated(command, mb, suites, watchers).verdict, command);

const readDenyReason = (
	command: string,
	mb: number,
	suites = 0,
	watchers = 0,
) => {
	const deny = denyOf(gated(command, mb, suites, watchers).verdict);
	if (deny === undefined) throw new Error(`${command} was not refused`);
	return deny;
};

const warning = (command: string, mb: number, suites: number, watchers = 0) => {
	const v = gated(command, mb, suites, watchers).verdict;
	expect(v).not.toHaveProperty("deny");
	const prelude = preludeOf(v);
	if (!prelude) throw new Error(`${command} drew no warning`);
	return prelude;
};

describe("warns under the ~3350 MB resting floor (a whole suite's rung, #2772)", () => {
	it("warns a `npm run test` under the floor", () => {
		expect(gatedVerdict(queued(WHOLE), 1000)).toBe("warn");
	});

	it('judges a quoted `npm run "test"` (#1528)', () => {
		expect(gatedVerdict(`npm run "test"`, 1000)).toBe("deny");
	});

	it("warns a `npm run build`", () => {
		expect(gatedVerdict("npm run build", 1000)).toBe("warn");
	});

	it("warns a bare `next build`", () => {
		expect(gatedVerdict("next build", 1000)).toBe("warn");
	});

	it("names the offending command in the warning", () => {
		const r = gated(WHOLE, 1000);
		expect(r.text).toMatch(/npm run test/);
		expect(r.text).toMatch(/1000 MB/);
	});

	it("warns at one MB under the floor and allows at the floor", () => {
		expect(gatedVerdict(queued(WHOLE), 3349)).toBe("warn");
		expect(gatedVerdict(queued(WHOLE), 3350)).toBe("allow");
	});
});

describe("the memory ladder queues a launch under its rung (#2305)", () => {
	it.each([
		['flock /l -c "true\nnpm run test"', "npm run test -- --queue"],
		['flock /l -c "true; npm run test"', "npm run test -- --queue"],
		['sh -c "npm run test"', "npm run test -- --queue"],
		['bash -ec "true; npm run test"', "npm run test -- --queue"],
		[
			'flock /l -c "npm run test -- a.test.ts"',
			"npm run test -- a.test.ts --queue",
		],
	])(
		"hands back the launch a -c string runs, %s, as itself",
		(command, fix) => {
			expect(readDenyReason(command, 1000).split("\n")[0]).toBe(
				`Run the command with this launch in place of its own: ${fix}`,
			);
			const resubmitted = command.replace(
				fix.replace(/ (-- )?--queue$/, ""),
				fix,
			);
			expect(gatedVerdict(resubmitted, 1000), resubmitted).not.toBe("deny");
		},
	);

	it("denies a whole suite under the floor, line one its `--queue` form", () => {
		const reason = readDenyReason(WHOLE, 1000);
		expect(reason.split("\n")[0]).toBe(`Run instead: ${WHOLE} --queue`);
		expect(reason).toMatch(
			/MemAvailable is 1000 MB, under the ~3350 MB docs\/environment\.md §6 says a test run needs resting/,
		);
		expect(reason).toMatch(/`--queue` waits for this gate/);
		expect(reason).toMatch(
			/`run-vitest\.js` reaps finished sessions before the wait/,
		);
	});

	it("names the limb each deny was reached on, for the queue's poll", () => {
		expect(gateOf(gated(WHOLE, 1000, 0).verdict)).toEqual({
			limb: "memory",
			mb: 1000,
			rungMb: 3350,
			busy: 0,
		});
		expect(gateOf(gated(WHOLE, ROOMY_MB, NEIGHBOURS_AT_CAP).verdict)).toEqual({
			limb: "count",
		});
	});

	it("clamps a rung past MemTotal less earlyoom's line, and says so", () => {
		const part = "npm run test -- a.test.ts";
		const ceiling = 9930 - EARLYOOM_FLOOR_MB;
		const ladder = suiteRungMb(4 * WHOLE_SUITE_WORKERS + 1);
		const { verdict, text } = judge(part, 4219, psWith(4), { totalMb: 9930 });
		expect(gateOf(verdict)).toEqual({
			limb: "memory",
			mb: 4219,
			rungMb: ceiling,
			ladderMb: ladder,
			busy: 4 * WHOLE_SUITE_WORKERS,
		});
		expect(text).toContain(
			`under the ~${ceiling} MB docs/environment.md §6 says a test run needs resting for the 1 vitest worker(s) its named files can occupy, beside ${4 * WHOLE_SUITE_WORKERS} running (clamped from ~${ladder} MB, out of the machine's reach`,
		);
		expect(
			gateOf(judge(part, ceiling, psWith(4), { totalMb: 9930 }).verdict),
		).toBeUndefined();
	});

	it("gives the vitest workers it read running, and none where `ps` went unread (#4783)", () => {
		expect(gateOf(gated(WHOLE, 1000, 0).verdict)).toMatchObject({
			busy: 0,
		});
		expect(gateOf(gatedOn(WHOLE, 1000, null).verdict)).not.toHaveProperty(
			"busy",
		);
	});

	it("charges a suite only the climb its rung does not count (#3488, #4111)", () => {
		expect(gateOf(gated(WHOLE, 3500, 0).verdict)).toBeUndefined();
		const { verdict: charged, text } = judge(WHOLE, 3500, psWith(0), {
			climb: { "off-rung": 500, all: 900 },
		});
		expect(gateOf(charged)).toEqual({
			limb: "memory",
			mb: 3500,
			rungMb: 3350,
			climbMb: 500,
			busy: 0,
		});
		expect(text).toContain(
			"MemAvailable is 3500 MB, less 500 MB the queues' running launches its rung does not count have yet to draw, under the ~3350 MB",
		);
	});

	it("charges a build every queue's climb, its rung counting no suite (#4112)", () => {
		const { text } = judge("npm run build", 3000, psWith(0), {
			climb: { "off-rung": 500, all: 900 },
		});
		expect(text).toContain(
			"MemAvailable is 3000 MB, less 900 MB the queues' running launches have yet to draw, under the ~",
		);
	});

	it("judges the rung the launch would reach", () => {
		expect(warning(queued(WHOLE), inBand2(), 1)).toMatch(
			/under the ~5200 MB .* as suite 2 of 3/,
		);
		expect(gatedVerdict(queued(WHOLE), inBand2(), 0)).toBe("allow");
	});

	it("refuses below the floor and allows at it", () => {
		expect(gatedVerdict(WHOLE, 3349)).toBe("deny");
		expect(gatedVerdict(WHOLE, 3350)).toBe("allow");
	});

	it("names the runner's own reap on the bare runner route (#6263)", () => {
		expect(readDenyReason("node scripts/run-vitest.js", 1000)).toMatch(
			/`run-vitest\.js` reaps finished sessions before the wait/,
		);
	});

	it("names the reap command where the launch does not reap for itself", () => {
		expect(readDenyReason("pytest", 1000)).toMatch(
			/Reaping finished-but-resident sessions \(`node \S*reap-finished-sessions\.js`\)/,
		);
	});

	it("sends a non-vitest runner through queue-run.js", () => {
		expect(readDenyReason("pytest", 1000)).toMatch(/`queue-run\.js` waits/);
	});

	it("tells a watcher to free memory first, no queue taking one", () => {
		expect(readDenyReason("npm run test:watch", 1000).split("\n")[0]).toMatch(
			/^Reap finished sessions .* or wait for MemAvailable to reach ~3350 MB, then re-run — a watcher never finishes, so no queue takes it: npm run test:watch$/,
		);
	});

	it.each([
		[
			"a `--queue` launch, which waits for this gate",
			"npm run test -- --queue",
		],
		["a build, off the ladder", "npm run build"],
	])("only warns %s", (_what, command) => {
		expect(gatedVerdict(command, 1000)).toBe("warn");
	});
});

describe("allows above the floor and anything not a test/build", () => {
	it("allows a `npm run test` with headroom to spare", () => {
		expect(gatedVerdict(WHOLE, 4000)).toBe("allow");
	});

	it("allows an unrelated command regardless of headroom", () => {
		expect(gatedVerdict("git status", 100)).toBe("allow");
	});

	it("allows `npm run test:py` — the ladder was measured against vitest, not pytest", () => {
		expect(gatedVerdict("npm run test:py", 100)).toBe("allow");
		expect(gatedVerdict("npm run test:py -- scripts", 100)).toBe("allow");
	});

	it("allows a command that only mentions the words, never runs them", () => {
		expect(gatedVerdict('echo "reminder: npm run test later"', 100)).toBe(
			"allow",
		);
	});
});

describe("judges a narrowed run on the full-suite ladder (mantahostels#1906, mantahostels#3209)", () => {
	it("warns under the one-suite floor", () => {
		expect(gatedVerdict(queued("npm run test:changed"), 1000)).toBe("warn");
	});

	it("allows above it", () => {
		expect(gatedVerdict("npm run test:changed", 4000)).toBe("allow");
	});

	it("takes the rung the running count reaches, as a full run does", () => {
		expect(gated(queued("npm run test:changed"), inBand2(), 1).text).toMatch(
			/as suite 2 of 3/,
		);
	});

	it("warns past the last measured rung", () => {
		expect(gatedVerdict(queued("npm run test:changed"), 9000, 3)).toBe("warn");
	});

	it("counts a running `--changed` suite as a neighbour", () => {
		const p = psListing(["node /r/node_modules/.bin/vitest run --changed"]);
		expect(gatedOn(queued(WHOLE), inBand2(), p).text).toMatch(
			/as suite 2 of 3/,
		);
	});

	it("drops the narrow-the-run advice, which it has already taken", () => {
		expect(gated(queued("npm run test:changed"), 1000).text).toMatch(
			/already narrowed as far as it goes/,
		);
		expect(gated(queued("npm run test:changed"), 1000).text).not.toMatch(
			/narrow the run/,
		);
		expect(gated(queued("npm run test -- --full"), 1000).text).toMatch(
			/narrow the run/,
		);
	});

	it("reads a bare `npm run test` as narrowed and `--full` as the whole suite", () => {
		for (const cmd of [WHOLE, "npm test"]) {
			const out = gated(queued(cmd), 1000).text;
			expect(out).toMatch(/already narrowed as far as it goes/);
			expect(out).not.toMatch(/narrow the run/);
		}
		const full = gated(queued("npm run test -- --full"), 1000).text;
		expect(full).toMatch(/or narrow the run/);
		expect(full).not.toMatch(/already narrowed as far as it goes/);
	});

	it("judges a `--full` launch as a bare `npm run test` was judged", () => {
		const out = gated(queued("npm run test -- --full"), 1000).text;
		expect(out).toMatch(/reaps finished sessions before vitest starts/);
		expect(gatedVerdict(queued("npm run test -- --full"), 1000)).toBe("warn");
		expect(gatedVerdict(queued("npm run test -- --full"), 4000)).toBe("allow");
		expect(gatedVerdict(queued("npm run test -- --full"), 9000, 3)).toBe(
			"warn",
		);
	});

	it("reads the wrapper form on the same flag", () => {
		for (const cmd of [
			"node scripts/run-vitest.js",
			"npm test -- --full",
			"node scripts/run-vitest.js --full",
		]) {
			const out = gated(queued(cmd), 1000).text;
			const narrow = /already narrowed as far as it goes/.test(out);
			expect([cmd, narrow]).toEqual([cmd, !cmd.includes("--full")]);
		}
	});

	it("leaves the deny and the queue allowance alone", () => {
		for (const cmd of [WHOLE, "npm run test -- --full"]) {
			expect([cmd, gatedVerdict(cmd, 8000, NEIGHBOURS_AT_CAP)]).toEqual([
				cmd,
				"deny",
			]);
			expect([
				cmd,
				gatedVerdict(`${cmd} --queue`, 8000, NEIGHBOURS_AT_CAP),
			]).toEqual([cmd, EXEMPTED]);
		}
	});

	it("keeps a watcher off the narrowed reading", () => {
		expect(gated("npm run test:watch", 1000).text).not.toMatch(
			/already narrowed as far as it goes/,
		);
	});

	it("keeps `test:changed` out of the deny text and out of the watcher text", () => {
		expect(gated(WHOLE, 8000, NEIGHBOURS_AT_CAP).text).not.toMatch(
			/test:changed/,
		);
		expect(gated("npm run test:watch", 99_999, 0).text).not.toMatch(
			/test:changed/,
		);
	});

	it("tells both npm suite commands they reap for themselves, so the reading is not the thing to stop on", () => {
		for (const cmd of [WHOLE, "npm run test:changed"]) {
			const out = gated(queued(cmd), 1000).text;
			expect([cmd, out]).toEqual([
				cmd,
				expect.stringMatching(/does not say what the run will get/),
			]);
			expect(out).not.toMatch(/reap-finished-sessions\.js/);
		}
	});

	it("scopes the bare `npm test` form, which reaches the same reaping runner", () => {
		const out = gated(queued("npm test"), 1000).text;
		expect(out).toMatch(/needs resting/);
		expect(out).toMatch(/does not say what the run will get/);
	});

	it("gives both npm suite commands the reaps-for-itself lever at rungs 2 and 3", () => {
		for (const cmd of [WHOLE, "npm run test:changed"]) {
			for (const [mb, suites] of [
				[inBand2(), 1],
				[inBand3(), 2],
			] as const) {
				const out = gated(queued(cmd), mb, suites).text;
				expect([cmd, suites, out]).toEqual([
					cmd,
					suites,
					expect.stringMatching(
						new RegExp(
							`as suite ${suites + 1} of 3[\\s\\S]*does not say what the run will get`,
						),
					),
				]);
				expect(out).not.toMatch(/reap-finished-sessions\.js/);
			}
		}
	});

	it("says the reap reaches no live neighbour, whichever lever it offers", () => {
		expect(gated(queued(WHOLE), 1000).text).toMatch(/LIVE neighbour/);
		expect(gated("npm run build", 1000).text).toMatch(/LIVE neighbours/);
	});

	it("hands the reap command to a run that does not reap for itself", () => {
		const out = gated("npm run build", 1000).text;
		expect(out).toMatch(/node scripts\/reap-finished-sessions\.js/);
		expect(out).not.toMatch(/reaps finished sessions before vitest starts/);
	});
});

describe("counts an open watcher, and prices it as a full rung (mantahostels#1927)", () => {
	it("counts an open watcher as a neighbour", () => {
		expect(gatedVerdict(queued(WHOLE), inBand2(), 0, 0)).toBe("allow");
		expect(gatedVerdict(queued(WHOLE), inBand2(), 0, 1)).toBe("warn");
		expect(gated(queued(WHOLE), inBand2(), 0, 1).text).toMatch(
			/as suite 2 of 3/,
		);
	});

	it("counts watchers and one-shot runs into the same rung", () => {
		const mb = inBand3();
		expect(warning(queued(WHOLE), mb, 1, 0)).not.toMatch(/as suite 3 of 3/);
		expect(gatedVerdict(queued(WHOLE), mb, 1, 1)).toBe("warn");
		expect(gated(queued(WHOLE), mb, 1, 1).text).toMatch(/as suite 3 of 3/);
	});

	it("puts a launch past the cap when watchers make up the count", () => {
		expect(gatedVerdict(queued(WHOLE), 99_999, 0, 3)).toBe("warn");
		expect(gated(queued(WHOLE), 99_999, 0, 3).text).toMatch(/would be suite 4/);
	});

	it("does not count a binary whose name merely starts with vitest", () => {
		expect(gatedVerdict(WHOLE, ladder1(), 0, 0)).toBe("allow");
	});

	it("tells a capped launch to close a watcher rather than wait for it", () => {
		const out = gated(WHOLE, 99_999, 0, 4).text;
		expect(out).toMatch(/Every one of them is an open watcher/);
		expect(out).not.toMatch(/Wait for one to finish/);
	});

	it("still offers the wait where a one-shot run is among the neighbours", () => {
		const out = gated(queued(WHOLE), 99_999, 2, 2).text;
		expect(out).toMatch(
			/Wait for a one-shot run to finish, or close one of the 2/,
		);
	});

	it("keeps the plain wait advice when no watcher is running", () => {
		expect(gated(queued(WHOLE), 99_999, 4, 0).text).toMatch(
			/Wait for one to finish/,
		);
	});
});

describe("tells the two spellings of a one-shot apart (mantahostels#1927)", () => {
	it("counts a `--run` suite as a one-shot, not a watcher", () => {
		const ps = psListing(
			Array.from({ length: 4 }, () => "node /r/node_modules/.bin/vitest --run"),
		);
		const out = gatedOn(queued(WHOLE), 99_999, ps).text;
		expect(out).toMatch(/would be suite 5/);
		expect(out).toMatch(/Wait for one to finish/);
		expect(out).not.toMatch(/open watcher/);
	});

	it("counts a one-shot whose subcommand follows an option", () => {
		const ps = psListing(
			Array.from(
				{ length: 3 },
				() => "node /r/node_modules/.bin/vitest --silent --run",
			),
		);
		const out = gatedOn(queued(WHOLE), 99_999, ps).text;
		expect(out).toMatch(/would be suite 4/);
		expect(out).toMatch(/Wait for one to finish/);
		expect(out).not.toMatch(/open watcher/);
	});

	it("keeps a watcher a watcher when `run` appears later in its argv", () => {
		const ps = psListing(
			Array.from(
				{ length: 4 },
				() => "node /r/node_modules/.bin/vitest --watch -t run",
			),
		);
		const out = gatedOn(WHOLE, 99_999, ps).text;
		expect(out).toMatch(/Every one of them is an open watcher/);
		expect(out).not.toMatch(/Wait for one to finish/);
	});

	it("still counts it toward the rung", () => {
		const ps = psListing(["node /r/node_modules/.bin/vitest --run --changed"]);
		expect(gatedOn(queued(WHOLE), inBand2(), ps).text).toMatch(
			/as suite 2 of 3/,
		);
	});

	it("counts a line that merely names the binary, as the header says it does", () => {
		const ps = psListing(
			Array.from({ length: 3 }, () => "less /r/node_modules/.bin/vitest"),
		);
		expect(gatedOn(queued(WHOLE), 99_999, ps).text).toMatch(/would be suite 4/);
	});

	it("still misfiles `--watch=false`, as the header says it does", () => {
		const ps = psListing(
			Array.from(
				{ length: 4 },
				() => "node /r/node_modules/.bin/vitest --watch=false",
			),
		);
		expect(gatedOn(WHOLE, 99_999, ps).text).toMatch(/open watcher/);
	});
});

describe("counts one line per real suite, never its wrappers (#1127)", () => {
	const runLine = "node_modules/.bin/vitest run";
	const wrapped = [
		`/bin/bash -c source /snap.sh && eval 'timeout 300 ${runLine}'`,
		`timeout 300 ${runLine}`,
		`node ${runLine}`,
	];

	it("reads a wrapped run as one suite", () => {
		expect(gatedOn(queued(WHOLE), inBand2(), psListing(wrapped)).text).toMatch(
			/as suite 2 of 3/,
		);
	});

	it("skips every shell and unwrap wrapper as argv[0]", () => {
		const lines = [
			"bash",
			"timeout 300",
			"sh",
			"-bash",
			"dash",
			"/usr/bin/zsh",
			"nohup",
			"setsid",
			"env",
			"time",
			"command",
			"stdbuf",
			"nice",
			"ionice",
			"xargs",
			"sudo",
		].map((w) => `${w} ${runLine}`);
		const ps = psListing([...lines, `node ${runLine}`]);
		expect(gatedOn(queued(WHOLE), inBand2(), ps).text).toMatch(
			/as suite 2 of 3/,
		);
	});

	it("skips a wrapped watcher too, so it is not filed as a second watcher", () => {
		const watch = "node_modules/.bin/vitest";
		const ps = psListing(
			Array.from({ length: 3 }, (_, i) => [
				`/bin/bash -c ${watch}`,
				`node /r${i}/${watch}`,
			]).flat(),
		);
		const out = gatedOn(queued(WHOLE), 99_999, ps).text;
		expect(out).toMatch(/would be suite 4/);
		expect(out).toMatch(/Every one of them is an open watcher/);
	});
});

describe("never counts a `vitest list` selection probe as a suite (#1180)", () => {
	const runLine = "node /r/node_modules/.bin/vitest run";
	const listLine =
		"node /r/node_modules/.bin/vitest list --changed HEAD --filesOnly";

	it("reads 2 `vitest run` + 1 `vitest list` as 2, neither filed as a watcher", () => {
		const out = gatedOn(
			queued(WHOLE),
			inBand2(),
			psListing([runLine, runLine, listLine]),
		).text;
		expect(out).toMatch(/as suite 3 of 3/);
		expect(out).not.toMatch(/open watcher/);
	});

	it("still counts a run whose `-t` filter is the word list", () => {
		const ps = psListing([runLine, runLine, `${runLine} -t list`]);
		expect(gatedOn(queued(WHOLE), 99_999, ps).text).toMatch(/would be suite 4/);
	});
});

describe("judges a `npm run test:watch` launch (mantahostels#1927)", () => {
	it("denies under the one-suite floor, as a full run does, quoting the free memory", () => {
		const out = gated("npm run test:watch", 1000).text;
		expect(out).toMatch(/MemAvailable is 1000 MB/);
		expect(out).toMatch(/needs resting/);
	});

	it("takes the rung the running count reaches", () => {
		const files = ["a", "b", "c", "d", "e"].map((f) => `scripts/${f}.test.ts`);
		const part = psListing([
			`node /r/node_modules/.bin/vitest run ${files.join(" ")}`,
		]);
		expect(gatedOn("npm run test:watch", inBand2(), part).text).toMatch(
			/under the ~5200 MB .* for 10 vitest workers, 5 of them already running/,
		);
	});

	it("warns even with headroom to spare, because the rung is held not spent", () => {
		expect(gatedVerdict("npm run test:watch", 99_999, 0)).toBe("warn");
		const out = gated("npm run test:watch", 99_999, 0).text;
		expect(out).toMatch(/holds a full rung for as long as it stays open/);
		expect(out).toMatch(/The command: npm run test:watch/);
		expect(out.trimEnd()).toMatch(/npm run test:watch[^a-z]*$/);
	});

	it("carries the watcher limb on the memory deny too", () => {
		const out = gated("npm run test:watch", 1000).text;
		expect(out).toMatch(/MemAvailable is 1000 MB/);
		expect(out).toMatch(/holds a full rung for as long as it stays open/);
		expect(out.match(/holds a full rung/g)?.length).toBe(1);
	});

	it("carries it on the count-cap deny too", () => {
		const out = gated("npm run test:watch", 99_999, 3).text;
		expect(out).toMatch(/3 whole suite\(s\) already running/);
		expect(out).toMatch(/holds a full rung for as long as it stays open/);
	});

	it("hands it the reap command, not the reaps-for-itself lever", () => {
		const out = gated("npm run test:watch", 1000).text;
		expect(out).toMatch(/node scripts\/reap-finished-sessions\.js/);
		expect(out).not.toMatch(/reaps finished sessions before vitest starts/);
	});
});

describe("carries the watcher limb across a compound command (mantahostels#1978)", () => {
	it("puts the limb on an earlier segment's headroom warning", () => {
		const out = gated("npm run build && npm run test:watch", 1000).text;
		expect(out).toMatch(/a build run needs resting/);
		expect(out).toMatch(/Another segment of this command opens a WATCHER/);
		expect(out).toMatch(/holds a full rung for as long as it stays open/);
		expect(out.match(/holds a full rung/g)?.length).toBe(1);
	});

	it("names the watcher's segment, while the warning names its own", () => {
		const out = gated("npm run build && npm run test:watch", 1000).text;
		expect(out).toMatch(/WATCHER \(`npm run test:watch`\)/);
		expect(out.trimEnd()).toMatch(/The command: npm run build[^a-z]*$/);
	});

	it("does it for an earlier `npm run test` segment too", () => {
		const out = gated("npm run test && npm run test:watch", 1000).text;
		expect(out).toMatch(/a test run needs resting/);
		expect(out).toMatch(/Another segment of this command opens a WATCHER/);
	});

	it("leaves the first-person limb on the watcher's own segment", () => {
		const out = gated("npm run build && npm run test:watch", 99_999).text;
		expect(out).toMatch(/This opens a WATCHER, which runs the whole suite/);
		expect(out).not.toMatch(/Another segment/);
		expect(out.trimEnd()).toMatch(/The command: npm run test:watch[^a-z]*$/);
	});

	it("puts the limb on a bare `npm test` segment", () => {
		const out = gated("npm test && npm run test:watch", 1000).text;
		expect(out).toMatch(/a test run needs resting/);
		expect(out).toMatch(/Another segment of this command opens a WATCHER/);
	});

	it("hangs the limb off a `||` branch that may never run", () => {
		const out = gated("npm run build || npm run test:watch", 1000).text;
		expect(out).toMatch(/a build run needs resting/);
		expect(out).toMatch(/Another segment of this command opens a WATCHER/);
	});

	it("adds no limb to a compound that opens no watcher", () => {
		const out = gated("npm run build && npm run test", 1000).text;
		expect(out).toMatch(/needs resting/);
		expect(out).not.toMatch(/WATCHER/);
	});
});

describe("its row fails closed (#4128)", () => {
	const judged = (command: string, throwing?: string) => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "suite-row-"));
		try {
			return runCore(
				"guard-suite-concurrency",
				buildToolCall("Bash", { command }),
				{
					root,
					throwing,
				},
			);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	};

	it("refuses a launch the core throws on, naming the fault", () => {
		const { output, logs: said } = judged(WHOLE, "core broke");
		expect(output).toEqual({
			permissionDecision: "deny",
			permissionDecisionReason:
				"guard-suite-concurrency could not judge this call, and it fails closed: core broke",
		});
		expect(said).toEqual(["core threw — refused: core broke"]);
	});

	it("refuses the same throw on any call its `if` admits, launch or not", () => {
		expect(
			judged("node --version", "core broke").output?.permissionDecision,
		).toBe("deny");
	});

	it("still allows a call it has no opinion on", () => {
		expect(judged("node --version").output).toBeNull();
	});
});

describe("fails open", () => {
	it("allows unchecked where MemAvailable cannot be read", () => {
		expect(failOpen(WHOLE).verdict).toBeNull();
	});

	it("records that fail-open", () => {
		failOpen(WHOLE);
		expect(readRecords()).toContain("MemAvailable unreadable");
	});

	it("records nothing when MemAvailable reads fine, warn or allow", () => {
		expect(gatedVerdict(WHOLE, 1000)).toBe("deny");
		expect(gatedVerdict(WHOLE, 4000)).toBe("allow");
		expect(readRecords()).toBe("");
	});
});

describe("counts the suites already running (mantahostels#1906)", () => {
	it("picks the 2-suite rung when one is already going", () => {
		expect(gatedVerdict(queued(WHOLE), inBand2(), 0)).toBe("allow");
		expect(gatedVerdict(queued(WHOLE), inBand2(), 1)).toBe("warn");
	});

	it("picks the 3-suite rung when two are already going", () => {
		expect(warning(queued(WHOLE), inBand3(), 1)).not.toMatch(/as suite 3 of 3/);
		expect(warning(queued(WHOLE), inBand3(), 2)).toMatch(/as suite 3 of 3/);
	});

	it("warns past the cap however much memory is free, naming the suite count and the one-at-a-time rule", () => {
		expect(gatedVerdict(queued(WHOLE), 99_999, 1)).toBe("warn");
		const r = gated(queued(WHOLE), 99_999, 1);
		expect(r.text).toMatch(/would be suite 2/);
		expect(r.text).toMatch(/runs whole suites one at a time/);
	});

	it("warns one at a time, not on memory, at each rung its headroom meets", () => {
		for (const [mb, suites] of [
			[5200, 1],
			[7850, 2],
		]) {
			const out = warning(queued(WHOLE), mb, suites);
			expect(out).toMatch(/one at a time/);
			expect(out).not.toMatch(/MemAvailable is/);
		}
	});

	it("names the rung it judged the launch on, and the figure it used", () => {
		expect(gated(queued(WHOLE), inBand2(), 1).text).toMatch(/as suite 2 of 3/);
		expect(gated(queued(WHOLE), inBand2(), 1).text).toMatch(/~5200 MB/);
		expect(gated(queued(WHOLE), inBand3(), 2).text).toMatch(/~7850 MB/);
	});

	it("leaves a build on the one-suite floor whatever is running", () => {
		expect(gatedVerdict("npm run build", inBand2(), 3)).toBe("allow");
		expect(gatedVerdict("next build", 1000, 0)).toBe("warn");
	});

	const reasonFor = (command: string, lines: string[]) =>
		denyOf(
			gatedOn(command, ROOMY_MB, psListing(["bash -l", ...lines])).verdict,
		) ?? null;

	describe("a second build", () => {
		const runner = "node /r/node_modules/.bin/next build";
		const titled = "next-build (v16.3.3)";

		it.each([
			"npm run build",
			"next build",
			"npx next build",
			"/r/node_modules/.bin/next build",
			"timeout 600 npm run build",
			"npm --prefix app run build",
			"npm -C app run build",
			"npm --prefix=app --silent run build",
			"npm -w app run build",
			"npm run --silent build",
			"npm --loglevel warn run build",
			"npm --cache /tmp/npm-cache run build",
			"npm --userconfig .npmrc run --if-present build",
			"npm rum build",
			"npm run-s build",
		])(
			"%s beside a running `next build` is denied with the rule",
			(command) => {
				for (const line of [runner, titled]) {
					const why = reasonFor(command, [line]);
					expect(why).toContain("already running");
					expect(why).toContain("NEVER RUN TWO BUILDS");
					expect(why).toContain("[n]ext([- ]build| dev)");
				}
			},
		);

		it.each([
			"npm --prefix build run test",
			"npm -w build run lint",
			"npm --cache build run test",
			"npm --tag build run lint",
			"npm ru build",
		])("%s is not read as a build", (command) => {
			expect(reasonFor(command, [runner])).toBeNull();
		});

		it("does not count npm's own `npm run build` and `sh -c next build` lines", () => {
			expect(
				reasonFor("npm run build", ["npm run build", "sh -c next build"]),
			).toBeNull();
		});

		it("does not count a wrapper's line around the runner, only the runner's own", () => {
			expect(
				reasonFor("npm run build", [
					"timeout 600 /r/node_modules/.bin/next build",
				]),
			).toBeNull();
		});

		it("does not count a process that only quotes the words", () => {
			expect(
				reasonFor("npm run build", [
					'claude -p "run next build twice"',
					"vim docs/next build notes.md",
				]),
			).toBeNull();
		});

		it("does not count a running test suite as a build", () => {
			expect(
				reasonFor("npm run build", ["node /r/node_modules/.bin/vitest run"]),
			).toBeNull();
		});

		it("does not refuse a test suite beside a running build", () => {
			expect(reasonFor(WHOLE, [runner])).toBeNull();
		});
	});

	describe("a second dev server", () => {
		const devServer = [
			"node /r/node_modules/.bin/next dev",
			"next-server (v16.3.3)",
		];

		it.each([
			"npm run dev",
			"next dev",
			"npx next dev",
			"/r/node_modules/.bin/next dev --port 3001",
			"npm --prefix app run dev",
			"npm --loglevel warn run dev",
			"nohup npm run dev",
		])("%s beside a running `next dev` is denied with the rule", (command) => {
			const why = reasonFor(command, devServer);
			expect(why).toContain("`next dev` server is already running");
			expect(why).toContain("OR TWO DEV SERVERS");
		});

		it("allows the first dev server", () => {
			expect(reasonFor("npm run dev", [])).toBeNull();
		});

		it("does not count `next start`, npm's own lines or a build as a dev server", () => {
			expect(
				reasonFor("npm run dev", [
					"node /r/node_modules/.bin/next start",
					"next-server (v16.3.3)",
					"npm run dev",
					"sh -c next dev",
					"node /r/node_modules/.bin/next build",
				]),
			).toBeNull();
		});

		it("does not refuse a build beside a running dev server", () => {
			expect(reasonFor("npm run build", devServer)).toBeNull();
		});
	});

	it("falls back to the headroom floor when ps cannot be read, and records it", () => {
		expect(gatedOn(WHOLE, 1000, null).text).toMatch(/1000 MB/);
		expect(readRecords()).toContain(
			"ps unreadable — a suite launch judged as if no suite were running",
		);
	});

	it("still warns a watcher launch when ps cannot be read, recording ps as unreadable", () => {
		const r = gatedOn("npm run test:watch", 99_999, null);
		expect(r.text).toMatch(/This opens a WATCHER/);
		expect(readRecords()).toContain("ps unreadable");
	});

	it("treats a genuine zero count as a successful read, recording nothing", () => {
		expect(gatedVerdict(WHOLE, 1000, 0)).toBe("deny");
		expect(readRecords()).toBe("");
	});

	it("does not count the npm wrapper line as a second suite", () => {
		expect(gated(queued(WHOLE), inBand2(), 1).text).toMatch(/as suite 2 of 3/);
	});

	it("counts the runner, not its worker children", () => {
		const p = psListing([
			"node /r/node_modules/.bin/vitest run",
			...new Array(6).fill("node /r/node_modules/vitest/dist/workers/forks.js"),
		]);
		expect(gatedOn(queued(WHOLE), inBand2(), p).text).toMatch(
			/as suite 2 of 3/,
		);
	});
});

describe("reads npm's aliases as the launch `npm test` is (#4032)", () => {
	const UnderFloorMb = 1000;
	const buildDrawn = (command: string) => ({
		floor: gateOf(gated(command, UnderFloorMb, 0).verdict),
		cap: gatedVerdict(`${command} -- --full`, ROOMY_MB, NEIGHBOURS_AT_CAP),
	});
	let npmTest: ReturnType<typeof buildDrawn>;
	beforeEach(() => {
		npmTest = buildDrawn("npm test");
	});

	it("denies `npm test` on both limbs", () => {
		expect(npmTest.floor).toMatchObject({ limb: "memory" });
		expect(npmTest.cap).toBe("deny");
	});

	it.each([
		"npm t",
		"npm rum test",
		"npm urn test",
		"npm runScript test",
		"npm run-s test",
		"npm run-script test",
	])(
		"%s draws npm test's memory-rung and count-cap denies, its Run instead keeping the spelling",
		(command) => {
			expect(buildDrawn(command)).toEqual(npmTest);
			expect(readDenyReason(command, UnderFloorMb).split("\n")[0]).toBe(
				`Run instead: ${command} -- --queue`,
			);
		},
	);

	it("offers `node --run test` its queue behind the `--` node needs (#8474)", () => {
		expect(buildDrawn("node --run test")).toEqual(npmTest);
		for (const typed of ["node --run test", 'node "--run" test'])
			expect(readDenyReason(typed, UnderFloorMb).split("\n")[0]).toBe(
				`Run instead: ${typed} -- --queue`,
			);
	});
});

describe("the count cap denies a second whole suite (#2680, #155)", () => {
	it("denies a `npm run test` with the ladder's last rung already taken", () => {
		expect(gatedVerdict(WHOLE, 8000, NEIGHBOURS_AT_CAP)).toBe("deny");
	});

	it("denies with headroom to spare — this is not a headroom reading", () => {
		expect(gatedVerdict(WHOLE, ROOMY_MB, NEIGHBOURS_AT_CAP)).toBe("deny");
	});

	it("allows the first suite", () => {
		expect(gatedVerdict(WHOLE, 8000, 0)).toBe("allow");
	});

	it("denies the second and the third, one whole suite running at a time", () => {
		expect(gatedVerdict(WHOLE, 8000, 1)).toBe("deny");
		expect(gatedVerdict(WHOLE, 8000, 2)).toBe("deny");
	});

	it("allows a part-suite beside a whole suite", () => {
		expect(
			gatedVerdict(
				"npm run test -- scripts/a.test.ts",
				8000,
				NEIGHBOURS_AT_CAP,
			),
		).toBe("allow");
	});

	it("keeps the part-suite line at WHOLE_SLOT_BOUND, not at WHOLE_SUITE_WORKERS (#2931)", () => {
		const at = (command: string, ps: string) =>
			outcome(judge(command, ROOMY_MB, ps).verdict);
		const running = (n: number) =>
			psListing([`node /r/node_modules/.bin/vitest run ${namedFiles(n)}`]);
		expect(at("npm run test -- --full=flag", running(WHOLE_SLOT_BOUND))).toBe(
			"deny",
		);
		expect(
			at("npm run test -- --full=flag", running(WHOLE_SLOT_BOUND - 1)),
		).toBe("allow");
	});

	describe("weighs a running run by the weight its launch record carries (#2931)", () => {
		const listing = psListing(["node /r/node_modules/.bin/vitest run"]);
		const at = (weight: Weight | null) =>
			outcome(
				judge("npm run test -- --full=flag", ROOMY_MB, listing, {
					carriedOf: () => weight,
				}).verdict,
			);

		it("seats a whole suite beside a run carrying a part-suite's weight", () => {
			expect(at({ resolvedFiles: 40, wholeSlot: false })).toBe("allow");
		});

		it("holds it behind one carrying the whole slot", () => {
			expect(at({ resolvedFiles: 485, wholeSlot: true })).toBe("deny");
		});

		it("weighs a run carrying no record by its runner line", () => {
			expect(at(null)).toBe("deny");
		});
	});

	describe("never holds a touched run at the count cap (#2935)", () => {
		const oneWhole = psListing(["node /r/node_modules/.bin/vitest run"]);
		const at = (command: string) =>
			outcome(judge(command, ROOMY_MB, oneWhole).verdict);
		const named200 = Array.from(
			{ length: 200 },
			(_, i) => `scripts/t${i}.test.ts`,
		).join(" ");

		it("seats a 200-file named run beside a whole suite", () => {
			expect(at(`npm run test -- ${named200}`)).toBe("allow");
			expect(at(`node scripts/run-vitest.js ${named200}`)).toBe("allow");
		});

		it("seats a `--retest` beside it", () => {
			expect(at("npm run test -- --retest scripts/a.test.ts")).toBe("allow");
		});

		it("seats the bare default, a touched run", () => {
			expect(at("npm run test")).toBe("allow");
		});

		it("holds a `--changed` or `--full` run, which is no touched run", () => {
			expect(at("npm run test -- --changed")).toBe("deny");
			expect(at("npm run test -- --full=flag")).toBe("deny");
		});

		it("still charges a bare touched run, its files unresolved, a whole suite's rung", () => {
			const alone = (command: string) =>
				outcome(judge(command, 2000, psWith(0)).verdict);
			expect(alone("npm run test")).toBe("deny");
			expect(alone("npm run test -- scripts/a.test.ts")).toBe("allow");
		});
	});

	describe("weighs the queue's launch by the weight it carries (#2931)", () => {
		const oneWhole = psListing(["node /r/node_modules/.bin/vitest run"]);
		const at = (weight: Weight) =>
			outcome(
				judge("npm run test -- --changed", ROOMY_MB, oneWhole, {
					launchWeight: weight,
				}).verdict,
			);

		it("seats a `--changed` run resolving below the bound beside a whole suite", () => {
			expect(at({ resolvedFiles: 40, wholeSlot: false })).toBe("allow");
		});

		it("holds one resolving at the bound at the count cap", () => {
			expect(at({ resolvedFiles: WHOLE_SLOT_BOUND, wholeSlot: true })).toBe(
				"deny",
			);
		});
	});

	it("draws the one-at-a-time warn where an exempted launch gets through", () => {
		const { verdict: v, text } = gated(queued(WHOLE), 8000, NEIGHBOURS_AT_CAP);
		expect(v).not.toHaveProperty("deny");
		expect(text).toMatch(
			/This would be suite 2 on a machine that runs whole suites one at a time/,
		);
	});

	it("denies a `npm run test:changed` too", () => {
		expect(gatedVerdict("npm run test:changed", 8000, NEIGHBOURS_AT_CAP)).toBe(
			"deny",
		);
	});

	it('denies a quoted `npm run "test"` too', () => {
		expect(
			gatedVerdict(`npm run "test" -- --changed`, 8000, NEIGHBOURS_AT_CAP),
		).toBe("deny");
	});

	it.each(["", " -- --full", " -- tests/test_a.py"])(
		"gives a pytest-bodied `npm test%s` the verdict `test:py` gets (#8745)",
		(args) => {
			pkg = { test: "node scripts/run-pytest.js" };
			for (const running of [0, 1]) {
				const at = (command: string) =>
					outcome(judge(command, 8000, psWith(running)).verdict);
				expect(at(`npm test${args}`), `${running} running`).toBe(
					at(`npm run test:py${args}`),
				);
			}
		},
	);

	describe("a whole `npm run test:py` takes the whole-suite slot (#4775)", () => {
		const at = (command: string) =>
			fixChecked(
				judge(command, 8000, psWith(NEIGHBOURS_AT_CAP)).verdict,
				command,
			);

		it.each([
			["npm run test:py -- scripts", "a directory"],
			["npm run test:py -- --full", "the lone `--full`"],
			[
				"npm test:py -- --deselect scripts/lib/test_a.py::test_x",
				"a deselected test, the rest of the suite",
			],
			["node scripts/run-pytest.js --full", "the runner launched by path"],
			[`npm run test:py -- "scripts"`, "a quoted directory"],
		])("holds %s beside a whole suite — %s", (command) => {
			expect(at(command)).toBe("deny");
		});

		it.each([
			["npm run test:py -- scripts/lib/test_a.py", "a named test file"],
			[
				"npm run test:py -- -x scripts/test_a.py::test_one scripts/b_test.py",
				"named files, a node id and a flag",
			],
			["npm run test:py -- -k name scripts/test_a.py", "a file and a filter"],
		])("admits %s beside a whole suite — %s", (command) => {
			expect(at(command)).toBe("allow");
		});

		it("admits the bare run, a touched run", () => {
			expect(at("npm run test:py")).toBe("allow");
		});

		it.each([
			["npm run py", "allow"],
			["npm run py -- scripts/lib/test_a.py", "allow"],
			["npm run py -- scripts", "deny"],
		])(
			"judges `%s` on a script running the wrapper: %s",
			(command, verdict) => {
				pkgAt["/repo/py"] = { py: "node scripts/run-pytest.js" };
				expect(at(`cd /repo/py && ${command}`)).toBe(verdict);
			},
		);

		it("hands the launch through queue-run.js", () => {
			const v = gatedOn(
				"npm run test:py -- scripts",
				8000,
				psWith(NEIGHBOURS_AT_CAP),
			).verdict;
			expect(denyOf(v)?.split("\n")[0]).toBe(
				`Run instead${FG}: node scripts/queue-run.js -- npm run test:py -- scripts`,
			);
			expect(denyOf(v)).toMatch(/1 whole suite\(s\) already running/);
		});

		it("holds it beside a running whole pytest too", () => {
			const pytest = "python3 -m pytest -n 2 -p pytest_pass_plugin scripts";
			expect(
				outcome(
					gatedOn("npm run test:py -- scripts", 8000, psListing([pytest]))
						.verdict,
				),
			).toBe("deny");
		});

		it("is judged on the count alone: a lone one runs under the vitest rung", () => {
			expect(
				outcome(gatedOn("npm run test:py -- scripts", 100, psWith(0)).verdict),
			).toBe("allow");
		});

		it("passes through queue-run.js, warned", () => {
			expect(
				outcome(
					gatedOn(
						"node scripts/queue-run.js -- npm run test:py -- scripts",
						ROOMY_MB,
						psWith(NEIGHBOURS_AT_CAP),
					).verdict,
				),
			).toBe("warn");
		});
	});

	it("counts an open watcher as the suite already running", () => {
		expect(gatedVerdict(WHOLE, 8000, 0, NEIGHBOURS_AT_CAP)).toBe("deny");
	});

	it("leaves a build alone — it is not on the ladder and not counted", () => {
		expect(gatedVerdict("npm run build", 8000, NEIGHBOURS_AT_CAP)).toBe(
			"allow",
		);
	});

	it("denies a watcher launch when a one-shot is already running", () => {
		expect(gatedVerdict("npm run test:watch", 8000, NEIGHBOURS_AT_CAP)).toBe(
			"deny",
		);
	});

	it("still applies the memory ladder once nothing else is running", () => {
		expect(gatedVerdict(WHOLE, 1000, 0)).toBe("deny");
	});

	it("allows unchecked when ps cannot be read — the gate fails open", () => {
		expect(gatedOn(WHOLE, 8000, null).verdict).not.toHaveProperty("deny");
	});

	describe("what the refusal tells the session", () => {
		const reason = () => readDenyReason(WHOLE, 8000, NEIGHBOURS_AT_CAP);

		it("says the machine runs one at a time", () => {
			expect(reason()).toContain(
				"1 whole suite(s) already running, and the machine runs one at a time",
			);
		});

		const typedFixes = [
			[WHOLE, `${WHOLE} --queue`, ""],
			["npm test -- --changed", "npm test -- --changed --queue", ""],
			[
				"npm run test -- --full=push",
				"npm run test -- --full=push --queue",
				"",
			],
			[
				"node scripts/run-vitest.js --changed",
				"node scripts/run-vitest.js --changed --queue",
				FG,
			],
			[
				"timeout 900 npm run test:changed > log 2>&1",
				"timeout 900 npm run test:changed > log 2>&1 -- --queue",
				"",
			],
			[
				"npm run test -- --changed # why",
				"npm run test -- --changed --queue",
				"",
			],
		];
		const compound = 'cd x && npm run test -- -t "a & b" 2>&1 | tail -5';

		it("opens with the launch as typed, `--queue` added", () => {
			for (const [command, fix, how] of typedFixes)
				expect(
					readDenyReason(command, 8000, NEIGHBOURS_AT_CAP).split("\n")[0],
					command,
				).toBe(`Run instead${how}: ${fix}`);
		});

		it("fences a launch spanning lines, where `opens with the launch as typed` keeps a one-line launch inline (#7405)", () => {
			for (const t of ['-t "a\nb"', "-t 'a \\\nb'"])
				for (const [command, opener] of [
					[`npm run test -- ${t}`, "Run instead:"],
					[
						`cd x && npm run test -- ${t} | tail -5`,
						"Run the command with this launch in place of its own:",
					],
				]) {
					const want = `${opener}\n\`\`\`\nnpm run test -- ${t} --queue\n\`\`\`\n`;
					expect(
						readDenyReason(command, 8000, NEIGHBOURS_AT_CAP).slice(
							0,
							want.length,
						),
						command,
					).toBe(want);
				}
		});

		it("tells a compound command to keep its other parts", () => {
			expect(
				readDenyReason(compound, 8000, NEIGHBOURS_AT_CAP).split("\n")[0],
			).toBe(
				'Run the command with this launch in place of its own: npm run test -- -t "a & b" 2>&1 --queue',
			);
		});

		it("allows every launch it suggests, re-submitted at the cap", () => {
			for (const command of [
				...typedFixes.map(([typed]) => typed),
				compound,
				"npm run test -- --changed 2>&1 | tail -5",
				"npm run test -- --changed >&2",
				"npm run test -- -t x 2>&1",
				'npm run test 2>&1 -- -t "a & b"',
			]) {
				const first = readDenyReason(command, 8000, NEIGHBOURS_AT_CAP).split(
					"\n",
				)[0];
				const fix = first.match(
					new RegExp(`^${OPENER}((.+?)(?: --)? --queue)$`),
				);
				expect(fix, `${command}: ${first}`).toBeTruthy();
				const [, suggested, launch] = fix as RegExpMatchArray;
				expect(suggested, command).not.toMatch(/--queue.*--queue|-- .*-- /);
				const resubmitted = command
					.replace(/\s*#.*$/, "")
					.replace(launch, suggested);
				expect(
					gatedVerdict(resubmitted, 8000, NEIGHBOURS_AT_CAP),
					resubmitted,
				).not.toBe("deny");
			}
		});

		it("reads `--queue` and `--` behind a redirection", () => {
			for (const command of [
				"npm run test 2>&1 -- --changed --queue | tail -5",
				"npm run test > log 2>&1 -- --changed --queue",
				"npm run test -- -t x 2>&1 --queue",
				"npm run test &>log -- --changed --queue",
				'npm run test 2>&1 -- -t "a & b" --queue',
			])
				expect(gatedVerdict(command, 8000, NEIGHBOURS_AT_CAP), command).toBe(
					EXEMPTED,
				);
		});

		it("reads no `--queue` that is not this launch's own as its flag", () => {
			for (const command of [
				'npm run test 2>&1 -- -t "--queue"',
				'grep -c "npm run test 2>&1 --queue" log; npm run test -- --changed',
				'echo "npm run test 2>&1 -- --queue" && npm run test -- --changed',
				"echo npm run test 2>&1 --queue && npm run test -- --changed",
			])
				expect(gatedVerdict(command, 8000, NEIGHBOURS_AT_CAP), command).toBe(
					"deny",
				);
		});

		it("opens a watcher's refusal with the wait, the queue not applying", () => {
			expect(
				readDenyReason("npm run test:watch", 8000, NEIGHBOURS_AT_CAP).split(
					"\n",
				)[0],
			).toBe(
				"Wait for one to finish, then re-run — a watcher never finishes, so no queue takes it: npm run test:watch",
			);
		});

		it("keeps its reasons out of the deny", () => {
			expect(reason()).not.toContain("TWO AND THREE ARE NOT REFUSED");
		});

		it("tells a session waiting on watchers alone that they never finish", () => {
			const r = readDenyReason(WHOLE, 8000, 0, NEIGHBOURS_AT_CAP);
			expect(r).toContain("never finishes on its own");
		});
	});
});

describe("`--queue` is a lever a session may choose (mantahostels#2024, #155)", () => {
	it("never refuses a queued launch, whatever the count", () => {
		expect(gatedVerdict(queued(WHOLE), 8000, NEIGHBOURS_AT_CAP)).toBe(EXEMPTED);
		expect(gatedVerdict(queued(WHOLE), 8000, NEIGHBOURS_PAST_LADDER)).toBe(
			EXEMPTED,
		);
		expect(gatedVerdict(queued(WHOLE), 8000, 0)).toBe("allow");
	});

	it("takes the wrapper's own spelling too", () => {
		expect(
			gatedVerdict(
				"node scripts/run-vitest.js --changed --queue",
				8000,
				NEIGHBOURS_AT_CAP,
			),
		).toBe(EXEMPTED);
	});

	it("still denies the same launch without the flag", () => {
		expect(gatedVerdict(WHOLE, 8000, NEIGHBOURS_AT_CAP)).toBe("deny");
	});

	it("denies `--queue` after the script name, which npm keeps, where `-- --queue` is never refused (#6065)", () => {
		expect(
			gatedVerdict(
				"npm run test --queue -- --changed",
				8000,
				NEIGHBOURS_AT_CAP,
			),
		).toBe("deny");
	});

	it("does not exempt a queued launch from the memory ladder", () => {
		expect(gatedVerdict("npm run test -- --queue", 1000, 0)).toBe("warn");
	});

	it("is not mistaken for a named test file", () => {
		expect(
			gatedVerdict(
				"node scripts/run-vitest.js --changed",
				8000,
				NEIGHBOURS_AT_CAP,
			),
		).toBe("deny");
	});

	it("hands back `--queue` after `--` where the launch carried npm's, never the swallowed one (#6065)", () => {
		const out = gated(
			"npm run test --queue -- --changed",
			8000,
			NEIGHBOURS_AT_CAP,
		).text;
		expect(out.split("\n")[0]).toContain("npm run test -- --changed --queue");
	});

	it("names the queue route in the denial, so a session need not invent one", () => {
		const out = gated(WHOLE, 8000, NEIGHBOURS_AT_CAP).text;
		expect(out).toMatch(/--queue/);
		expect(out).toMatch(/Do not write your own waiter/);
	});
});

describe("`--queue` only where package.json's script runs run-vitest.js (#552)", () => {
	const scripts = (body: string, name = "test") => {
		pkg = { [name]: body };
	};

	it("reads the script from the folder a leading cd moves to (#6930)", () => {
		scripts("node scripts/run-vitest.js");
		pkgAt = { "/plain": { test: "vitest run" } };
		expect(
			readDenyReason(
				"cd /plain && npm run test",
				8000,
				NEIGHBOURS_AT_CAP,
			).split("\n")[0],
		).toMatch(/: node scripts\/queue-run\.js -- npm run test$/);
		expect(
			textOf(gated("npm run test", 8000, NEIGHBOURS_AT_CAP).verdict),
		).not.toMatch(/queue-run\.js/);
	});

	it("offers an adopter's plain-vitest `test` queue-run.js, not the flag (#1776)", () => {
		scripts("vitest run");
		expect(readDenyReason("npm run test", 8000, NEIGHBOURS_AT_CAP)).toMatch(
			/^Run instead[^`]*`timeout: 15000`: node scripts\/queue-run\.js -- npm run test\n/,
		);
	});

	it("fences a queue-run.js launch spanning lines, where `offers an adopter's plain-vitest `test` queue-run.js, not the flag` keeps a one-line launch inline (#7405)", () => {
		scripts("vitest run");
		expect(
			readDenyReason('npm run test -- -t "a\nb"', 8000, NEIGHBOURS_AT_CAP),
		).toMatch(
			/^Run instead[^`]*`timeout: 15000`:\n```\nnode scripts\/queue-run\.js -- npm run test -- -t "a\nb"\n```\n/,
		);
	});

	it("exempts no `--queue` the plain script would refuse, and re-issues the launch through queue-run.js without it", () => {
		scripts("vitest run");
		expect(
			gatedVerdict("npm run test -- --queue", 8000, NEIGHBOURS_AT_CAP),
		).toBe("deny");
		expect(
			readDenyReason("npm run test -- --queue", 8000, NEIGHBOURS_AT_CAP),
		).toMatch(
			/^Run instead[^`]*`timeout: 15000`: node scripts\/queue-run\.js -- npm run test\n/,
		);
		expect(
			readDenyReason(
				"npm run test -- --queue --changed",
				8000,
				NEIGHBOURS_AT_CAP,
			),
		).toMatch(
			/^Run instead[^`]*`timeout: 15000`: node scripts\/queue-run\.js -- npm run test -- --changed\n/,
		);
		expect(
			gatedVerdict(
				"node scripts/queue-run.js -- npm run test",
				8000,
				NEIGHBOURS_AT_CAP,
			),
		).not.toBe("deny");
	});

	it("gives a watcher the wait, not queue-run.js, whichever body its script has (#1927)", () => {
		const wait =
			"Wait for one to finish, then re-run — a watcher never finishes, so no queue takes it: npm run test:watch";
		for (const body of [
			"NODE_OPTIONS=--max-old-space-size=2048 vitest",
			"node scripts/run-vitest.js --watch",
		]) {
			scripts(body, "test:watch");
			for (const command of [
				"npm run test:watch",
				"npm run test:watch -- --queue",
			])
				expect(
					readDenyReason(command, 8000, NEIGHBOURS_AT_CAP).split("\n")[0],
					`${body}: ${command}`,
				).toBe(wait);
			expect(
				readDenyReason(
					"cd /tmp && npm run test:watch",
					8000,
					NEIGHBOURS_AT_CAP,
				).split("\n")[0],
				body,
			).toBe(
				"Wait for one to finish, then re-run the command with this launch in place of its own — a watcher never finishes, so no queue takes it: npm run test:watch",
			);
		}
	});

	it("fences a watcher's launch spanning lines, the clause above the fence, where `gives a watcher the wait, not queue-run.js, whichever body its script has` keeps a one-line launch inline (#7570)", () => {
		scripts("vitest", "test:watch");
		expect(
			readDenyReason(
				'npm run test:watch -- -t "a\nb"',
				8000,
				NEIGHBOURS_AT_CAP,
			),
		).toMatch(
			/^Wait for one to finish, then re-run — a watcher never finishes, so no queue takes it:\n```\nnpm run test:watch -- -t "a\nb"\n```\n/,
		);
	});

	it("still offers the flag where the script reaches the runner through the resolver", () => {
		scripts("node scripts/lib/resolve-core.js scripts/run-vitest.js");
		expect(readDenyReason(WHOLE, 8000, NEIGHBOURS_AT_CAP)).toMatch(
			/^Run instead[^`]*`timeout: 15000`: npm run test -- --changed --queue\n/,
		);
		expect(gatedVerdict(queued(WHOLE), 8000, NEIGHBOURS_AT_CAP)).toBe(EXEMPTED);
	});
});

describe("the wrapper form is in scope, so it is not a bypass (mantahostels#2015)", () => {
	it("denies a launch in a heredoc or here-string a shell runs as its script (#6528)", () => {
		expect(
			gatedVerdict(
				["bash <<'EOF'", "npm run test", "EOF"].join("\n"),
				1000,
				NEIGHBOURS_AT_CAP,
			),
		).toBe("deny");
		expect(
			gatedVerdict("bash <<< 'npm run test'", 1000, NEIGHBOURS_AT_CAP),
		).toBe("deny");
	});

	it("denies a whole-suite `node scripts/run-vitest.js --changed` — `npm run test` renamed", () => {
		expect(
			gatedVerdict(
				"node scripts/run-vitest.js --changed",
				8000,
				NEIGHBOURS_AT_CAP,
			),
		).toBe("deny");
	});

	it("never refuses one naming its own test files, which is bounded", () => {
		expect(
			gatedVerdict(
				"node scripts/run-vitest.js scripts/foo.test.ts",
				8000,
				NEIGHBOURS_AT_CAP,
			),
		).toBe("allow");
		expect(
			gatedVerdict(
				"node scripts/run-vitest.js scripts/foo.test.ts",
				ROOMY_MB,
				NEIGHBOURS_PAST_LADDER,
			),
		).toBe("warn");
	});

	it("never refuses a bounded run carrying flags around the path", () => {
		expect(
			gatedVerdict(
				'node scripts/run-vitest.js scripts/foo.test.ts -t "a name"',
				8000,
				NEIGHBOURS_AT_CAP,
			),
		).toBe("allow");
		expect(
			gatedVerdict(
				"node scripts/run-vitest.js -t foo scripts/foo.test.ts",
				8000,
				NEIGHBOURS_AT_CAP,
			),
		).toBe("allow");
		expect(
			gatedVerdict(
				"node scripts/run-vitest.js 'scripts/foo.test.ts'",
				8000,
				NEIGHBOURS_AT_CAP,
			),
		).toBe("allow");
	});

	it("denies one whose only bare word is a flag's value", () => {
		for (const command of [
			"node scripts/run-vitest.js -t foo",
			"node scripts/run-vitest.js --testNamePattern foo",
		])
			expect(gatedVerdict(command, 8000, NEIGHBOURS_AT_CAP), command).toBe(
				"deny",
			);
	});

	it("denies one carrying flags and no path at all", () => {
		expect(
			gatedVerdict(
				"node scripts/run-vitest.js --changed",
				8000,
				NEIGHBOURS_AT_CAP,
			),
		).toBe("deny");
	});

	it("still puts an unbounded wrapper run on the memory ladder", () => {
		expect(gatedVerdict("node scripts/run-vitest.js", 1000, 0)).toBe("deny");
	});

	it("reads the path's last segment, not any node command", () => {
		expect(
			gatedVerdict("node scripts/something-else.js", 8000, NEIGHBOURS_AT_CAP),
		).toBe("allow");
	});

	it("counts a redirection as the end of the arguments, not a path", () => {
		expect(
			gatedVerdict(
				"node scripts/run-vitest.js --changed > /tmp/out.log",
				8000,
				NEIGHBOURS_AT_CAP,
			),
		).toBe("deny");
	});
});

describe("a run naming its test files is charged by the vitest workers it can occupy (#2558)", () => {
	const routes = {
		npm: (files: string) => `npm run test -- ${files}`,
		wrapper: (files: string) => `node scripts/run-vitest.js ${files}`,
	};
	const one = "scripts/a.test.ts";
	const two = "scripts/a.test.ts scripts/b.test.ts";
	const three = "scripts/a.test.ts scripts/b.test.ts scripts/c.test.ts";
	const atBound = namedFiles(WHOLE_SLOT_BOUND);

	it.each([
		[two, "allow"],
		[three, "allow"],
		[namedFiles(WHOLE_SLOT_BOUND - 1), "allow"],
		[atBound, "allow"],
	])("beside a whole suite, `%s` gets %s", (files, want) => {
		expect(gatedVerdict(routes.npm(files), 8000, NEIGHBOURS_AT_CAP)).toBe(want);
	});

	describe.each(Object.entries(routes))("on the %s route", (_route, launch) => {
		it("passes a one-file run at 1,650 MB and refuses it at 1,600 MB with no suite running", () => {
			expect(gatedVerdict(launch(one), 1650, 0)).toBe("allow");
			expect(gatedVerdict(launch(one), 1600, 0)).toBe("deny");
		});

		it("refuses a run at the whole-slot bound under a whole suite's rung, never at the count cap (#2935)", () => {
			expect(gatedVerdict(launch(atBound), ladder1() - 1, 0)).toBe("deny");
			expect(gatedVerdict(launch(atBound), 8000, NEIGHBOURS_AT_CAP)).toBe(
				"allow",
			);
		});

		it("passes a two-file run beside three suites at 8,900 MB and refuses it at 8,850 MB", () => {
			expect(gatedVerdict(launch(two), 8900, NEIGHBOURS_PAST_LADDER)).toBe(
				"warn",
			);
			expect(gatedVerdict(launch(two), 8850, NEIGHBOURS_PAST_LADDER)).toBe(
				"deny",
			);
		});
	});

	it("names the rung it judged a part-suite on, and hands back `--queue`", () => {
		const reason = readDenyReason(routes.npm(two), 2150 - 1, 0);
		expect(reason.split("\n")[0]).toBe(
			`Run instead: npm run test -- ${two} --queue`,
		);
		expect(reason).toMatch(
			/under the ~2150 MB .* for the 2 vitest worker\(s\) its named files can occupy, beside 0 running,/,
		);
	});

	it.each([
		[0, one, 1650],
		[0, two, 2150],
		[0, three, 2700],
		[1, one, 3650],
		[1, two, 4000],
		[2, one, 5750],
		[2, two, 6300],
		[3, one, 8400],
		[3, two, 8900],
	])("with %i suites running rests `%s` on %i MB", (suites, files, rung) => {
		expect(gatedVerdict(routes.npm(files), rung, suites)).not.toBe("deny");
		expect(gatedVerdict(routes.npm(files), rung - 1, suites)).toBe("deny");
	});

	it.each([
		[1, wholeRung(1)],
		[2, wholeRung(2)],
	])(
		"with %i suites running rests a queued whole suite on %i MB",
		(suites, rung) => {
			expect(warning(queued(WHOLE), rung, suites)).not.toMatch(
				/MemAvailable is/,
			);
			expect(warning(queued(WHOLE), rung - 1, suites)).toMatch(
				/MemAvailable is/,
			);
		},
	);

	it.each([
		WHOLE,
		"npm run test -- --adopt x.js",
		"npm run test -- --adopt scripts/foo.test.ts",
		"npm run test -- -t foo",
		"npm run test:changed",
		"npm run test:changed -- scripts/foo.test.ts",
	])("charges `%s`, which names no bound, a whole suite", (command) => {
		expect(gatedVerdict(command, 8000, NEIGHBOURS_AT_CAP)).toBe("deny");
		expect(gatedVerdict(command, ladder1() - 1, 0)).toBe("deny");
	});

	it.each([
		"npm run test -- run scripts/foo.test.ts",
		"npm run test -- -t scripts/foo.test.ts",
	])("charges `%s` a whole suite, its file no bound (#2559)", (command) => {
		expect(gatedVerdict(command, 8000, NEIGHBOURS_AT_CAP)).toBe("deny");
		expect(gatedVerdict(command, ladder1() - 1, 0)).toBe("deny");
	});

	it("still refuses a watcher, which runs the whole suite whatever it names", () => {
		expect(
			gatedVerdict(
				"npm run test:watch -- scripts/foo.test.ts",
				8000,
				NEIGHBOURS_AT_CAP,
			),
		).toBe("deny");
	});

	it("never refuses a queued part-suite", () => {
		expect(gatedVerdict(`${routes.npm(one)} --queue`, 1000, 0)).toBe("warn");
	});
});

describe("a running vitest run is weighed by the workers its runner line names (#2560)", () => {
	const runner = (tail: string) => `node /r/node_modules/.bin/vitest${tail}`;
	const oneFile = runner(" run --passWithNoTests a.test.ts");
	const gatedWith = (command: string, mb: number, lines: string[]) =>
		outcome(gatedOn(command, mb, psListing(lines)).verdict);
	const full = "npm run test -- --full=flag";

	it("passes a whole launch beside one running 1-file run at 3,650 MB and refuses it at 3,600 MB", () => {
		expect(gatedWith(full, 3650, [oneFile])).toBe("allow");
		expect(gatedWith(full, 3600, [oneFile])).toBe("deny");
	});

	it("takes no slot of the count cap for three running 1-file runs, charging their workers alone", () => {
		const three = [oneFile, oneFile, oneFile];
		expect(gatedWith(full, 4350, three)).toBe("allow");
		expect(gatedWith(full, 4300, three)).toBe("deny");
	});

	it("weighs a running `-t foo a.test.ts` run at 1 worker", () => {
		const line = [runner(" run -t foo a.test.ts")];
		expect(gatedWith(full, 3650, line)).toBe("allow");
		expect(gatedWith(full, 3600, line)).toBe("deny");
	});

	const whole = runner(" run");
	it.each([
		[[oneFile], full, 6],
		[[oneFile, oneFile], full, 7],
		[[whole, whole, whole, oneFile], "npm run test -- scripts/a.test.ts", 17],
		[
			[whole, whole, whole, runner(" run a.test.ts b.test.ts")],
			"npm run test -- scripts/a.test.ts",
			18,
		],
	] as const)(
		"rests the launch on suiteRungMb's rung (case %#, %i workers)",
		(lines, command, workers) => {
			const reason = gatedOn(command, 1000, psListing([...lines])).text;
			expect(/under the ~(\d+) MB/.exec(reason)?.[1]).toBe(
				String(suiteRungMb(workers)),
			);
		},
	);

	it("names the workers it judged a whole launch on beside a part-suite", () => {
		expect(gatedOn(full, 2450, psListing([oneFile])).text).toContain(
			"needs resting for 6 vitest workers, 1 of them already running",
		);
	});

	it.each([
		["a filter word", runner(" run run a.test.ts")],
		["a watcher", runner(" a.test.ts")],
	])(
		"counts a running run carrying %s toward the cap, as whole",
		(_kind, line) => {
			expect(gatedWith(full, 8000, [line, line, line])).toBe("deny");
		},
	);
});

describe("strips a wrapper before the scope test (mantahostels#2511)", () => {
	it.each([
		"env npm run test -- --changed",
		"nohup npm run test -- --changed",
		"setsid npm run test -- --changed",
		"time npm run test -- --changed",
		"command npm run test -- --changed",
		"stdbuf -oL npm run test -- --changed",
		"timeout 900 npm run test -- --changed",
		"timeout -k 10 900 npm run test -- --changed",
		"env -u FOO npm run test -- --changed",
		"env -C /tmp npm run test -- --changed",
		"env --unset FOO npm run test -- --changed",
		"env --chdir /tmp npm run test -- --changed",
		"/usr/bin/env npm run test -- --changed",
		"nohup setsid env npm run test -- --changed",
		"scripts/bg-run.sh run suite npm run test -- --changed",
	])("denies `%s` with a suite already running", (command) => {
		expect(gatedVerdict(command, 8000, NEIGHBOURS_AT_CAP)).toBe("deny");
	});

	it("puts a wrapped launch on the memory ladder too", () => {
		expect(gatedVerdict("env npm run test", 1000, 0)).toBe("deny");
	});

	it("strips a wrapper in front of the runner form", () => {
		expect(
			gatedVerdict(
				"env node scripts/run-vitest.js --changed",
				8000,
				NEIGHBOURS_AT_CAP,
			),
		).toBe("deny");
	});

	it.each([
		"env npm run lint",
		"scripts/bg-run.sh check npm run test",
		"scripts/bg-run.sh npm run test",
		"npx vitest run",
	])("does not read `%s` as a suite launch", (command) => {
		expect(gatedVerdict(command, 8000, NEIGHBOURS_AT_CAP)).toBe("allow");
	});

	it.each(["env", "timeout 900", "scripts/bg-run.sh run suite"])(
		"allows `%s`, which wraps nothing",
		(command) => {
			expect(gatedVerdict(command, 8000, NEIGHBOURS_AT_CAP)).toBe("allow");
		},
	);

	it("counts a wrapped watcher as the watcher it opens", () => {
		expect(
			readDenyReason("env npm run test:watch", 8000, NEIGHBOURS_AT_CAP),
		).toContain("WATCHER");
	});
});

describe("strips the rest of the wrapper class (mantahostels#2552)", () => {
	it.each([
		"sudo npm run test -- --changed",
		"sudo -u root npm run test -- --changed",
		"nice npm run test -- --changed",
		"nice -n 5 npm run test -- --changed",
		"nice -5 npm run test -- --changed",
		"ionice -c2 npm run test -- --changed",
		"ionice -c 2 -n 0 npm run test -- --changed",
		"xargs npm run test -- --changed",
		"xargs -n 1 npm run test -- --changed",
		"xargs -I {} npm run test -- --changed",
		"nice ionice -c 2 npm run test -- --changed",
		"stdbuf -o L npm run test -- --changed",
		"stdbuf -i 0 -e L npm run test -- --changed",
		"env -S 'npm run test -- --changed'",
		"env --split-string 'npm run test -- --changed'",
		"env --split-string='npm run test -- --changed'",
		"xargs --eof npm run test -- --changed",
		"xargs --replace npm run test -- --changed",
		"sudo -h npm run test -- --changed",
		"sudo -D /tmp npm run test -- --changed",
		"sudo --user root npm run test -- --changed",
		"sudo --close-from 3 npm run test -- --changed",
	])("denies `%s` with a suite already running", (command) => {
		expect(gatedVerdict(command, 8000, NEIGHBOURS_AT_CAP)).toBe("deny");
	});

	it.each([
		"FOO=1 sudo npm run test -- --changed",
		"FOO=1 nice -n 5 npm run test -- --changed",
		"FOO=1 ionice -c 2 npm run test -- --changed",
		"FOO=1 xargs -n 1 npm run test -- --changed",
		"FOO=1 stdbuf -o L npm run test -- --changed",
		"FOO=1 stdbuf -i 0 -e L npm run test -- --changed",
		"env FOO=1 stdbuf -o L npm run test -- --changed",
		"FOO=1 env -S 'npm run test -- --changed'",
		"FOO=1 env --split-string 'npm run test -- --changed'",
		"FOO=1 env --split-string='npm run test -- --changed'",
		"env -S 'FOO=1 npm run test -- --changed'",
	])("denies `%s` with a suite already running", (command) => {
		expect(gatedVerdict(command, 8000, NEIGHBOURS_AT_CAP)).toBe("deny");
	});

	it.each(["env -S", "stdbuf -o", "xargs -n", "sudo -u"])(
		"allows `%s`, which wraps nothing",
		(command) => {
			expect(gatedVerdict(command, 8000, NEIGHBOURS_AT_CAP)).toBe("allow");
		},
	);

	it.each(["sudo npm run lint", "xargs grep -n test", "nice npm run lint"])(
		"does not read `%s` as a suite launch",
		(command) => {
			expect(gatedVerdict(command, 8000, NEIGHBOURS_AT_CAP)).toBe("allow");
		},
	);
});

describe("counts and judges a suite vitest does not run (#330)", () => {
	const vitest = "node /r/node_modules/.bin/vitest run";
	const nodeTest = "node --test --experimental-test-coverage";
	const nodeChild =
		"/usr/bin/node --test-coverage-lines=0 --test-isolation=process scripts/a.test.js";
	const guardOut = (
		command: string,
		lines: string[],
		config?: { suiteRunners: string[] },
	) => {
		if (config) runners = config.suiteRunners;
		return gatedOn(command, ROOMY_MB, psListing(["bash -l", ...lines]));
	};
	const judged = (
		command: string,
		lines: string[],
		config?: { suiteRunners: string[] },
	) => fixChecked(guardOut(command, lines, config).verdict, command);

	it("counts running `node --test`, pytest and Python test files toward the cap", () => {
		for (const other of [
			nodeTest,
			"python3 -m pytest -n 2",
			"/home/u/.venv/bin/pytest scripts",
		])
			expect(judged(WHOLE, [other])).toBe("deny");
	});

	it("reads a run naming its test files as a part-suite, holding no slot but charged a whole suite's workers (#5274)", () => {
		const named = [
			"node --test scripts/a.test.js",
			"pytest scripts/test_a.py",
			"python3 -m pytest -q scripts/test_a.py::t",
			"python3 scripts/footer_sources.test.py",
		];
		for (const other of named) {
			expect(judged(WHOLE, [other])).toBe("allow");
			expect(judged(other, ["python3 -m pytest"])).toBe("allow");
		}
		expect(gatedVerdict("node --test scripts/a.test.js", 3000)).toBe("deny");
	});

	it.each([
		"node --import tsx --test",
		"python3 -W ignore -m pytest tests/",
		"python3 -X dev -m pytest tests/",
		"python3 -mpytest tests/",
	])(
		"counts and judges `%s`, behind a flag's separate value (#8440)",
		(suite) => {
			expect(judged(WHOLE, [suite])).toBe("deny");
			expect(judged(suite, ["python3 -m pytest"])).toBe("deny");
			expect(judged(suite, [])).toBe("allow");
		},
	);

	it("counts a `node --test` run once, not once per child", () => {
		expect(guardOut(WHOLE, [nodeTest, nodeChild, nodeChild]).text).toMatch(
			/1 whole suite\(s\) already running/,
		);
	});

	it("does not count a script that merely takes a --test argument, or inline code", () => {
		expect(
			judged(WHOLE, [
				"node scripts/x.js --test",
				"python3 -c import sys;exec(eval(sys.stdin.readline()))",
				"python3 scripts/arctic_shift.py",
			]),
		).toBe("allow");
	});

	it("denies a second when the launch is itself one of them", () => {
		for (const launch of ["node --test", "python3 -m pytest", "pytest -x"])
			expect(judged(launch, ["python3 -m pytest scripts"])).toBe("deny");
		expect(judged("node --test", [])).toBe("allow");
	});

	const readDenyLine = (command: string) => {
		const deny = denyOf(
			gatedOn(command, ROOMY_MB, psListing([vitest, vitest, vitest])).verdict,
		);
		if (deny === undefined) throw new Error(`${command} was not refused`);
		return deny;
	};

	it("hands the launch through queue-run.js, not `--queue` (#1776)", () => {
		const reason = readDenyLine("node --test 2>&1");
		expect(reason.split("\n")[0]).toBe(
			`Run instead${FG}: node scripts/queue-run.js -- node --test 2>&1`,
		);
		expect(reason).not.toMatch(/run-vitest\.js's alone/);
	});

	it("puts queue-run.js behind the assignments and ahead of a wrapper", () => {
		expect(
			readDenyLine(`FOO=1 timeout 600 python3 -m pytest -k "a b"`).split(
				"\n",
			)[0],
		).toBe(
			`Run instead${FG}: FOO=1 node scripts/queue-run.js -- timeout 600 python3 -m pytest -k "a b"`,
		);
		expect(readDenyLine("cd sub && pytest -x").split("\n")[0]).toBe(
			`Run the command with this launch in place of its own${FG}: node scripts/queue-run.js -- pytest -x`,
		);
	});

	it("leaves a loop's or a condition's keyword out of the queued launch", () => {
		for (const command of [
			"for t in a b; do pytest -q; done",
			"if true; then pytest -q; fi",
			"true && { pytest -q; }",
		])
			expect(readDenyLine(command).split("\n")[0]).toBe(
				`Run the command with this launch in place of its own${FG}: node scripts/queue-run.js -- pytest -q`,
			);
	});

	it("lets a launch through queue-run.js past the cap, as it lets `--queue`", () => {
		const three = [nodeTest, nodeTest, "python3 -m pytest"];
		for (const launch of [
			"node scripts/queue-run.js -- node --test scripts/a.test.js",
			"timeout 900 node /p/scripts/queue-run.js -- pytest -x",
		])
			expect(judged(launch, three)).toBe("warn");
		expect(judged("node scripts/queue-run.js -- node --test", [])).toBe(
			"allow",
		);
	});

	it("counts a queue-run.js waiter as no suite of its own", () => {
		expect(
			judged(WHOLE, [
				"node /p/scripts/queue-run.js -- node --test scripts/a.test.js",
			]),
		).toBe("allow");
	});

	it("reads them as one-shots, never as open watchers", () => {
		const r = gatedOn(
			WHOLE,
			ROOMY_MB,
			psListing([nodeTest, nodeTest, "python3 -m pytest"]),
		);
		expect(r.text).toMatch(/Run instead: npm run test -- --changed --queue/);
		expect(r.text).not.toMatch(/watcher/);
	});

	it("counts and judges the host's declared suiteRunners", () => {
		const config = { suiteRunners: ["scripts/build-site.js"] };
		const build = "node /home/u/fb/scripts/build-site.js";
		expect(judged(WHOLE, [build], config)).toBe("deny");
		expect(judged("node scripts/build-site.js", [vitest], config)).toBe("deny");
	});

	it("reads a running gate seat as one whole suite, its own runners not counted again (#5274)", () => {
		const lanes = psListing(["node --test lanes/a", "node --test lanes/b"]);
		const seat = (under: boolean) =>
			judge(WHOLE, ROOMY_MB, lanes, {
				gateSeats: { count: 1, part: 0, under: () => under, unread: null },
			}).text;
		expect(seat(true)).toMatch(/1 whole suite\(s\) already running/);
		expect(seat(false)).toMatch(/3 whole suite\(s\) already running/);
		expect(
			denyOf(
				judge(WHOLE, ROOMY_MB, psListing(["bash -l"]), {
					gateSeats: { count: 1, part: 0, under: () => false, unread: null },
				}).verdict,
			),
		).toBeDefined();
	});

	it("reads a running short gate seat as a part-suite, its own runners not counted (#5450)", () => {
		const lanes = psListing(["node --test lanes/a", "node --test lanes/b"]);
		const short = judge(WHOLE, ROOMY_MB, lanes, {
			gateSeats: { count: 0, part: 1, under: () => true, unread: null },
		});
		expect(denyOf(short.verdict)).toBeUndefined();
	});

	it("counts every runner as itself, and logs why, where the gate seats will not read (#5301)", () => {
		const lanes = psListing(["node --test lanes/a", "node --test lanes/b"]);
		const why = "the suite queue /q would not read (EACCES: permission denied)";
		expect(
			judge(WHOLE, ROOMY_MB, lanes, {
				gateSeats: { count: 0, part: 0, under: () => true, unread: why },
			}).text,
		).toMatch(/2 whole suite\(s\) already running/);
		expect(logs).toContain(
			`${why} — every runner counted as itself, a gate seat's included`,
		);
	});

	it("ignores a runner script no config declares", () => {
		const build = "node /home/u/fb/scripts/build-site.js";
		expect(judged(WHOLE, [build])).toBe("allow");
		expect(judged("node scripts/build-site.js", [vitest, vitest, vitest])).toBe(
			"allow",
		);
	});
});

const QUIET_MB = Math.floor(8_000_000 / 1024);
const QUIET_PS = "sleep 1\n";

const quiet = (command: string, over: Over = {}) =>
	decide(
		command,
		harness({ mb: QUIET_MB, ps: QUIET_PS, latches: {}, ...over }),
	);

describe("a suite launch on a quiet machine is handed the rule", () => {
	it.each([
		["npm run test", "the full suite"],
		["npm test", "the same script without `run`"],
		["npm run test:changed", "the narrowed run reads the same tree"],
	])("%s is handed suite-tree-dirty — %s", (command) => {
		const v = quiet(command);
		expect(v).not.toHaveProperty("deny");
		expect(handed(v)).toContain("suite-tree-dirty");
	});

	it("spends one id and stays far inside the ceiling", () => {
		const v = quiet("npm run test");
		expect(handed(v)).toEqual(["suite-tree-dirty"]);
		expect(preludeOf(v)).toBeUndefined();
		expect(
			Buffer.byteLength(readRuleText("suite-tree-dirty"), "utf8"),
		).toBeLessThan(4000);
	});
});

const carries = (clause: string) =>
	expect(readRuleText("suite-tree-dirty").replace(/\s+/g, " ")).toContain(
		clause,
	);

describe("the injected rule still carries its operative clauses", () => {
	it("a clause no fragment carries fails", () => {
		expect(() => carries("a clause no fragment carries")).toThrow();
	});

	it.each([
		["#273", "the incident, without which the rule is a bare assertion"],
		["globalSetup", "where the two messages come from"],
		["re-run before believing the result", "the act it asks for"],
		["saved before the run began", "the blind spot"],
	])("suite-tree-dirty keeps %s — %s", (clause) => {
		carries(clause);
	});
});

const FIGURE = (kind: string) =>
	`BEFORE THIS ${kind} RUN, MemAvailable reads ${QUIET_MB} MB.`;

describe("a build or a whole-suite launch is handed the memory figure (#2024)", () => {
	it.each([
		["npm run build", "a build", "BUILD"],
		["next build", "the direct form of one", "BUILD"],
		["npm run test -- --full=rule-edit", "the whole suite", "FULL TEST"],
		["npm run test:py", "the whole pytest suite", "FULL TEST"],
	])(
		"%s is handed the reading ahead of the rule — %s",
		(command, _why, kind) => {
			const v = quiet(command);
			expect(preludeOf(v)).toBe(FIGURE(kind));
			expect(handed(v)).toContain("memory-figure");
		},
	);

	it("a build is handed no suite-tree-dirty", () => {
		const v = quiet("npm run build");
		expect(handed(v)).toEqual(["memory-figure"]);
		expect(preludeOf(v)).toBe(FIGURE("BUILD"));
	});

	it.each([
		["npm run test", "a touched run, not the whole suite"],
		["npm run test:changed", "the explicit narrowed spelling"],
		[
			"npm run test:py -- scripts/lib/test_a.py",
			"a pytest run naming its file",
		],
		["npm run test:watch", "a watcher, which has no end to read after"],
	])("%s is handed no figure — %s", (command) => {
		const v = quiet(command);
		expect(preludeOf(v) ?? "").not.toContain("MemAvailable reads");
		expect(handed(v)).not.toContain("memory-figure");
	});

	it("hands no figure once the rule's latch is spent", () => {
		const v = quiet("npm run build", { latches: { "memory-figure": "" } });
		expect(preludeOf(v)).toBeUndefined();
		expect(injectRulesOf(v)).toContain("memory-figure");
	});

	it("reads the figure off the first build or whole-suite launch in the command", () => {
		const v = decide(
			"npm run build && npm run test -- --full",
			harness({ mb: QUIET_MB, ps: QUIET_PS, latches: {} }),
		);
		expect(preludeOf(v)).toBe(FIGURE("BUILD"));
	});

	it("a short machine gets the headroom warn, which names the reading, and no rule", () => {
		const v = quiet("npm run build", { mb: Math.floor(100_000 / 1024) });
		expect(preludeOf(v)).toContain("MemAvailable is 97 MB");
		expect(handed(v)).toEqual([]);
	});
});

describe("things that are not a suite launch", () => {
	it.each([
		[
			"npm run test:py -- scripts/lib/test_a.py",
			"pytest is off the ladder, and a named file owes no figure",
		],
		["npm run lint", "not a test run"],
		["echo 'npm run test when green'", "prose about a run"],
	])("%s is handed nothing — %s", (command) => {
		expect(quiet(command)).toBeNull();
	});
});

describe("a warning outranks the injection, and leaves it unlatched", () => {
	it("a watcher launch is warned about and handed no rule, on any machine", () => {
		const v = quiet("npm run test:watch");
		expect(preludeOf(v)).toContain("This opens a WATCHER");
		expect(injectRulesOf(v)).toEqual([]);
		expect(v).not.toHaveProperty("latchAfter");
	});

	it("a short machine gets the headroom warn and no rule", () => {
		const v = quiet("npm run test -- --queue", {
			mb: Math.floor(100_000 / 1024),
		});
		expect(preludeOf(v)).toContain("MemAvailable is");
		expect(injectRulesOf(v)).toEqual([]);
	});
});

const LIMB = "THE QUEUE LANDER RUNS THE WHOLE SUITE ON EVERY LAND";

const limbed = (command: string, renders: "0" | "1", over: Over = {}) => {
	vi.stubEnv("WFC_READ_GRAPH_RENDERS", renders);
	return decide(command, {
		...harness({ mb: QUIET_MB, ps: QUIET_PS, latches: {}, ...over }),
		fullLaunchPlain: (argv: string[], tree: string) => {
			asked.push(argv);
			return readFullLaunchPlain(argv, tree);
		},
	});
};

describe("a plain --full over a tree whose read graph renders is told the lander runs the whole suite", () => {
	it.each([
		["npm run test -- --full", "the spelling the rule itself names"],
		["npm test -- --full", "the same script without `run`"],
		["node scripts/run-vitest.js --full", "the wrapper, reached directly"],
		[`npm "run" "test" -- --full`, "quoted words, read as typed (#1528)"],
	])("%s draws the limb — %s", (command) => {
		const v = limbed(command, "1");
		expect(v).not.toHaveProperty("deny");
		expect(preludeOf(v)).toContain(LIMB);
		expect(preludeOf(v)).toContain("A SESSION OWES ONLY ITS TOUCHED TESTS");
		expect(preludeOf(v)).toContain("not a refusal");
		expect(latchAfterOf(v)).toBe("full-suite-admissible");
		expect(handed(v)).toContain("suite-tree-dirty");
	});

	it("asks the port about the launch's own argv, quoted words read as typed", () => {
		limbed(`npm "run" "test" -- --full`, "1");
		limbed("node scripts/run-vitest.js --full", "1");
		expect(asked).toEqual([["--full"], ["--full"]]);
	});

	it("stays plain under every wrapper flag the launch carries (#188)", () => {
		const cmd = "npm run test -- --full=rule-edit --queue --isolated --shared";
		expect(preludeOf(limbed(cmd, "1"))).toContain(LIMB);
	});

	it("rides ahead of the memory figure in one prelude", () => {
		const prelude = preludeOf(limbed("npm run test -- --full", "1")) ?? "";
		expect(prelude.indexOf(LIMB)).toBeGreaterThanOrEqual(0);
		expect(prelude.indexOf(LIMB)).toBeLessThan(
			prelude.indexOf(FIGURE("FULL TEST")),
		);
	});

	it("still travels once suite-tree-dirty's own latch is spent", () => {
		const v = limbed("npm run test -- --full", "1", {
			latches: { "suite-tree-dirty": "" },
		});
		expect(preludeOf(v)).toContain(LIMB);
	});

	it("is unsaid, and the port unasked, once its own latch is told", () => {
		const v = limbed("npm run test -- --full", "1", {
			told: ["full-suite-admissible"],
		});
		expect(preludeOf(v) ?? "").not.toContain(LIMB);
		expect(v).not.toHaveProperty("latchAfter");
		expect(asked).toEqual([]);
	});

	it("leaves the limb unsaid, on the record, where the port faults", () => {
		const v = quiet("npm run test -- --full", { plain: { fault: "boom" } });
		expect(preludeOf(v) ?? "").not.toContain(LIMB);
		expect(readRecords()).toContain(
			"the plain-`--full` check did not run — limb unsaid: boom",
		);
	});

	it("is outranked by a ladder warn on the same launch", () => {
		const v = limbed("npm run test -- --full --queue", "1", { mb: 1000 });
		expect(preludeOf(v)).toContain("MemAvailable is 1000 MB");
		expect(preludeOf(v)).not.toContain(LIMB);
		expect(asked).toEqual([]);
	});
});

describe("the limb is silent on everything else", () => {
	it.each([
		[
			"npm run test -- --full scripts/guard-suite-concurrency.test.ts",
			"named test files bound the run past the whole suite",
		],
		["npm run test -- --full -t nope", "a name filter narrows it further"],
		[
			"npm run test -- --full --testNamePattern=nope",
			"the long spelling of the same filter",
		],
		["npm run test -- --full --project unit", "a project filter, likewise"],
		["npm run test -- --full --project=unit", "and its `=` spelling"],
		["npm run test", "no --full at all: a touched run"],
		["npm run test:changed", "nor is the explicit narrowed spelling one"],
	])("%s draws no limb — %s", (command) => {
		expect(preludeOf(limbed(command, "1")) ?? "").not.toContain(LIMB);
	});

	it("is silent where the read graph will not render", () => {
		const v = limbed("npm run test -- --full", "0");
		expect(preludeOf(v) ?? "").not.toContain(LIMB);
		expect(handed(v)).toContain("suite-tree-dirty");
	});

	it("a watcher launch draws the watcher warning and no limb", () => {
		const v = limbed("npm run test:watch", "1");
		expect(preludeOf(v)).toContain("This opens a WATCHER");
		expect(preludeOf(v)).not.toContain(LIMB);
	});
});

describe("an adopter's whole-suite launch is handed rule:targeted-runs (#2237)", () => {
	const adopter = ({ test = "npm run test", script = "vitest run" } = {}) => {
		pkg = { test: script };
		return test;
	};
	const told = (
		command: string,
		declared: string,
		{ proven = true, modules = [] as string[] } = {},
	) =>
		handed(
			quiet(command, { declaredTest: declared, proven, modules }),
		).includes("targeted-runs");

	it.each([
		["npm run test", "as declared"],
		["npm test", "the same script without `run`"],
		["npm t", "npm's alias for `test`"],
		["npm run-script test", "npm's alias for `run`"],
		["npm rum test", "another alias for `run`"],
		["npm run test --", "a lone `--` narrows nothing"],
		["npm run --silent test", "an npm option before the script (#6059)"],
		["npm --silent test", "an npm option before `test` (#6059)"],
		["npm run test --silent", "an npm option after the script (#6065)"],
		["npm run test --queue", "`--queue` after the script, npm's own (#6065)"],
		["node --run test", "node's own script runner (#8474)"],
	])("%s is told — %s", (command) => {
		expect(told(command, adopter())).toBe(true);
	});

	it.each([
		["npm run test -- scripts/a.test.ts", "a named file"],
		["npm run test -- -t parses", "a name filter"],
		["npm run test:changed", "another script"],
		["npm --prefix ../other run test", "a run in another package (#6065)"],
	])("%s is not — %s", (command) => {
		expect(told(command, adopter())).toBe(false);
	});

	it("tells a declared script whose name holds an escaped blank (#6679); paired with 'npm run test is told — as declared'", () => {
		pkg = { "my suite": "vitest run" };
		expect(told("npm run my\\ suite", "npm run my\\ suite")).toBe(true);
	});

	it("leads the ids, ahead of the suite-tree-dirty rule", () => {
		const v = quiet("npm run test", { declaredTest: adopter() });
		expect(handed(v)).toEqual(["targeted-runs", "suite-tree-dirty"]);
	});

	it.each([[[]], [["roadmap"]], [["roadmap", "governance", "site"]]])(
		"is told with a fresh verdict proof whatever modules holds — %j",
		(modules) => {
			expect(told("npm run test", adopter(), { modules })).toBe(true);
		},
	);

	it.each([[[]], [["roadmap", "governance", "site", "mutation"]]])(
		"is silent with a stale or absent verdict proof whatever modules holds — %j",
		(modules) => {
			expect(told("npm run test", adopter(), { proven: false, modules })).toBe(
				false,
			);
		},
	);

	it("is silent where the declared command runs run-vitest.js, which selects from the diff", () => {
		expect(
			told("npm run test", adopter({ script: "node scripts/run-vitest.js" })),
		).toBe(false);
	});

	it("is silent where the host declares no test command", () => {
		adopter();
		expect(told("npm run test", "")).toBe(false);
	});

	it.each(["npm run-script unit", "npm rum unit", "npm runScript unit"])(
		"reads %s as a declared `npm run unit`, a script outside the suite's own (#4032)",
		(command) => {
			const declared = adopter({ test: "npm run unit" });
			pkg = { unit: "vitest run" };
			expect(told(command, declared)).toBe(true);
			expect(told("npm run unit -- a.test.ts", declared)).toBe(false);
		},
	);

	it("reads a declared command other than an npm script", () => {
		const declared = adopter({ test: "node --test" });
		expect(told("node --test", declared)).toBe(true);
		expect(told("node --test a.test.js", declared)).toBe(false);
	});

	it.each(["yarn test", "npx vitest run"])(
		"%s, declared, is told (#2303)",
		(command) => {
			expect(told(command, adopter({ test: command }))).toBe(true);
		},
	);
});

describe("a bare `tsc` the type-check slot would hold is sent to `queue-run.js --tsc` (#3163)", () => {
	const tscRung = rungMb(TSC5_PEAK_MB);
	const lightPeakMb = TSC5_PEAK_MB - 200;
	const running = psListing([
		"bash -l",
		"node /r/node_modules/.bin/tsc --noEmit",
	]);

	it.each([
		"tsc --noEmit",
		"npx tsc --noEmit",
		"node_modules/.bin/tsc -p tsconfig.strict.json --noEmit",
		"npm exec tsc -- --noEmit",
		"node node_modules/typescript/bin/tsc --noEmit",
		"node_modules/.bin/tsc6 -p tsconfig.build.json --noEmit",
	])(
		"%s beside a running `tsc` is denied, line one the wrapped form",
		(command) => {
			const { text } = judge(command, ROOMY_MB, running);
			expect(text.split("\n")[0]).toBe(
				`Run instead: node scripts/queue-run.js --tsc -- ${command}`,
			);
			expect(text).toContain("A `tsc` is already running");
		},
	);

	it("denies a TypeScript 7 launch beside a running 7.0 compiler (#4892)", () => {
		const native = psListing([
			"bash -l",
			"/r/node_modules/@typescript/typescript-linux-arm64/lib/tsc -p tsconfig.json --noEmit --checkers 2",
		]);
		const command = "node node_modules/@typescript/native/bin/tsc --noEmit";
		const { text } = judge(command, ROOMY_MB, native);
		expect(text.split("\n")[0]).toBe(
			`Run instead: node scripts/queue-run.js --tsc -- ${command}`,
		);
		expect(text).toContain("A `tsc` is already running");
	});

	it("holds a launch on its own compiler's rung (#4892)", () => {
		expect(rungMb(lightPeakMb)).toBeLessThan(tscRung);
		const reading = between(rungMb(lightPeakMb), tscRung);
		const on = (tscPeakMb: number) =>
			outcome(judge("tsc --noEmit", reading, psWith(0), { tscPeakMb }).verdict);
		expect(on(lightPeakMb)).toBe("allow");
		expect(on(TSC5_PEAK_MB)).not.toBe("allow");
	});

	describe("charges the compiler of the directory it launches in (#5216)", () => {
		const reading = between(rungMb(lightPeakMb), tscRung);
		const lightSession = { "/repo": lightPeakMb, "/other": TSC5_PEAK_MB };
		const heavySession = { "/repo": TSC5_PEAK_MB, "/other": lightPeakMb };
		const on = (command: string, tscPeaks: Record<string, number>) =>
			outcome(
				judge(command, reading, psWith(0), {
					tscPeaks,
					tscPeakMb: lightPeakMb,
				}).verdict,
			);

		it("a `cd` into a heavier compiler's tree from a lighter one's session is charged the heavier", () => {
			expect(on("cd /other && npx tsc --noEmit", lightSession)).toBe("deny");
		});

		it("a `cd` that may have failed is charged the heavier of both trees", () => {
			expect(on("cd /other && npx tsc --noEmit", heavySession)).toBe("allow");
			expect(on("cd /other; npx tsc --noEmit", heavySession)).toBe("deny");
		});

		it("no `cd` is charged the session tree's compiler", () => {
			expect(on("npx tsc --noEmit", lightSession)).toBe("allow");
			expect(on("npx tsc --noEmit", heavySession)).toBe("deny");
		});

		it("a directory the walk cannot name is charged the session tree, logged", () => {
			expect(on('cd "$DIR" && npx tsc --noEmit', heavySession)).toBe("deny");
			expect(readRecords()).toContain("a `tsc` launch's directory unknown");
		});
	});

	it("is denied under its rung, naming the reading and the rung", () => {
		const { text } = judge("tsc --noEmit", tscRung - 1, psWith(0));
		expect(text).toContain(
			`MemAvailable is ${tscRung - 1} MB, under the ~${tscRung} MB`,
		);
	});

	it("is denied where a queued launch's climb leaves it short of its rung (#3488)", () => {
		const mb = tscRung + 100;
		expect(outcome(judge("tsc --noEmit", mb, psWith(0)).verdict)).toBe("allow");
		const { verdict: charged, text } = judge("tsc --noEmit", mb, psWith(0), {
			climb: { "off-rung": 0, all: 200 },
		});
		expect(outcome(charged)).toBe("deny");
		expect(text).toContain(
			`MemAvailable is ${mb} MB, less 200 MB the queues' running launches have yet to draw, under the ~${tscRung} MB`,
		);
	});

	it("fences a launch spanning lines, where `%s beside a running `tsc` is denied, line one the wrapped form` keeps a one-line launch inline (#7405)", () => {
		const { text } = judge('tsc --noEmit -p "a\nb"', ROOMY_MB, running);
		expect(text).toMatch(
			/^Run instead:\n```\nnode scripts\/queue-run\.js --tsc -- tsc --noEmit -p "a\nb"\n```\n/,
		);
	});

	it("keeps the rest of a compound command", () => {
		const { text } = judge("cd app && npx tsc --noEmit", ROOMY_MB, running);
		expect(text.split("\n")[0]).toBe(
			"Run the command with this launch in place of its own: node scripts/queue-run.js --tsc -- npx tsc --noEmit",
		);
	});

	it.each([
		["a free slot", "tsc --noEmit", psWith(0)],
		[
			"the wrapped form",
			"node scripts/queue-run.js --tsc -- tsc --noEmit",
			running,
		],
		[
			"`npm run typecheck`, which holds the slot itself",
			"npm run typecheck",
			running,
		],
		["a word merely naming tsc", "cat tsconfig.json", running],
		["an unread `ps` at a roomy reading", "tsc --noEmit", null],
	])("passes %s", (_label, command, ps) => {
		expect(outcome(judge(command, ROOMY_MB, ps).verdict)).toBe("allow");
	});
});

describe("a whole-suite launch from a session in its own worktree (#4242)", () => {
	const Canary = "canary.test.ts";
	const declared = { test: "npm run test", testCanary: Canary };
	let at: { main: string; worktree: string };
	freshSandbox((sb) => {
		at = splitCheckout(path.join(sb.dir, "split"));
		const meminfo = path.join(sb.dir, "meminfo");
		fs.writeFileSync(meminfo, "MemAvailable: 67108864 kB\n");
		const ps = path.join(sb.dir, "ps");
		fs.writeFileSync(ps, "#!/bin/sh\necho '1 sleep 1'\n", { mode: 0o755 });
		vi.stubEnv("WFC_MEMINFO", meminfo);
		vi.stubEnv("WFC_PS", ps);
		writeHostConfig(at.main, { commands: declared });
		fs.writeFileSync(path.join(at.worktree, Canary), "it passes\n");
	});
	const plainScript = JSON.stringify({ scripts: { test: "vitest run" } });
	const wrappedScript = JSON.stringify({
		scripts: { test: "node scripts/run-vitest.js" },
	});
	const prove = () =>
		expect(
			ensureProof({
				root: at.worktree,
				command: declared.test,
				canary: Canary,
				markers: markersDir(at.main),
				run: (_line, { env }) =>
					env.WFC_VERDICT_PROBE
						? { code: 1, out: ` FAIL  ${Canary}\n` }
						: { code: 0, out: "" },
			}),
		).toEqual({ state: "fresh" });
	const told = () =>
		runCore(
			"guard-suite-concurrency",
			buildToolCall("Bash", { command: "npm run test" }),
			{
				root: at.main,
				worktree: at.worktree,
			},
		).output?.additionalContext ?? "";

	it("hands rule:targeted-runs where the worktree's test script is a plain vitest run with a fresh proof", () => {
		fs.writeFileSync(path.join(at.worktree, "package.json"), plainScript);
		fs.writeFileSync(path.join(at.main, "package.json"), wrappedScript);
		prove();
		expect(told()).toContain(readRuleText("targeted-runs"));
	});

	it("withholds it where no verdict proof was recorded", () => {
		fs.writeFileSync(path.join(at.worktree, "package.json"), plainScript);
		expect(told()).not.toContain(readRuleText("targeted-runs"));
	});

	it("withholds it once the proof is stale: the test script changed after the probe", () => {
		fs.writeFileSync(path.join(at.worktree, "package.json"), plainScript);
		prove();
		fs.writeFileSync(
			path.join(at.worktree, "package.json"),
			JSON.stringify({ scripts: { test: "vitest run --silent" } }),
		);
		expect(told()).not.toContain(readRuleText("targeted-runs"));
	});

	it("withholds it where the worktree's test script runs run-vitest.js, whatever the main checkout's says", () => {
		fs.writeFileSync(path.join(at.worktree, "package.json"), wrappedScript);
		fs.writeFileSync(path.join(at.main, "package.json"), plainScript);
		prove();
		expect(told()).not.toContain(readRuleText("targeted-runs"));
	});

	it("reads the declared test command from the main checkout's config, never the worktree's (#4274)", () => {
		fs.writeFileSync(path.join(at.worktree, "package.json"), plainScript);
		prove();
		expect(told()).toContain(readRuleText("targeted-runs"));
		writeHostConfig(at.main, { commands: {} });
		writeHostConfig(at.worktree, { commands: declared });
		expect(told()).not.toContain(readRuleText("targeted-runs"));
	});
});

describe("the Windows-memory hold (#4557, #4850)", () => {
	const buildWindows = (mb: number, pagesIn?: number): WindowsRead => ({
		state: "fresh",
		mb,
		ageS: 30,
		...(pagesIn === undefined ? {} : { pagesIn }),
	});

	it("sends a launch the guest admits to the queue while Windows is under its floor, naming the limb", () => {
		const { verdict: v, text } = judge("npm run test", ROOMY_MB, psWith(0), {
			windows: buildWindows(749),
		});
		expect(gateOf(v)).toEqual({ limb: "windows", mb: 749 });
		expect(text.split("\n")[0]).toBe("Run instead: npm run test -- --queue");
		expect(text).toContain(
			"Windows itself has 749 MB free (memwatch's win_avail_mb), under its 750 MB floor",
		);
	});

	it("admits a whole suite at a median day's free memory with Windows not paging, whatever it draws", () => {
		expect(
			outcome(
				judge("npm run test", ROOMY_MB, psWith(0), {
					windows: buildWindows(1700, 1500),
					climb: { "off-rung": 1000 },
				}).verdict,
			),
		).toBe("allow");
	});

	it("sends it to the queue while Windows pages hard, naming the paging", () => {
		const { verdict: v, text } = judge("npm run test", ROOMY_MB, psWith(0), {
			windows: buildWindows(2638, 171_984),
		});
		expect(gateOf(v)).toEqual({
			limb: "windows",
			mb: 2638,
			pagesIn: 171_984,
		});
		expect(text).toContain(
			"Windows is paging 171984 pages a minute in from disk, at or over its 100000 line, with 2638 MB free",
		);
	});

	it("fails open on a stale reading, recording it", () => {
		const { verdict: v } = judge("npm run test", ROOMY_MB, psWith(0), {
			windows: { state: "stale", why: "the newest reading is 400 s old" },
		});
		expect(outcome(v)).toBe("allow");
		expect(logs).toContain(
			"Windows memory unread — the newest reading is 400 s old; a test launch not held on it (#4557)",
		);
	});

	it("admits a run with a measured charge under the line while Windows is under its floor, and holds one with no charge or a charge at the line (#8734)", () => {
		const runCharged = (runCapMb?: number, pagesIn = 0) =>
			gateOf(
				judge("npm run test", ROOMY_MB, psWith(0), {
					launchWeight: { resolvedFiles: null, wholeSlot: false },
					windows: buildWindows(700, pagesIn),
					...(runCapMb === undefined ? {} : { runCapMb }),
				}).verdict,
			);

		expect(runCharged(71)).toBeUndefined();
		expect(runCharged(1200)).toMatchObject({ limb: "windows" });
		expect(runCharged()).toMatchObject({ limb: "windows" });
		expect(runCharged(71, 150_000)).toMatchObject({ limb: "windows" });
		expect(
			gateOf(
				judge("npm run test", ROOMY_MB, psWith(0), {
					launchWeight: { resolvedFiles: null, wholeSlot: false },
					windows: buildWindows(700),
					runCapMb: 71,
				}).verdict,
			),
		).toMatchObject({ limb: "windows" });
	});

	it("is silent where no memwatch runs", () => {
		expect(outcome(judge("npm run test", ROOMY_MB, psWith(0)).verdict)).toBe(
			"allow",
		);
		expect(logs).toEqual([]);
	});

	it("holds a bare `tsc` the slot's Windows limb holds, handing it the queue", () => {
		const { text } = judge("tsc --noEmit", ROOMY_MB, psWith(0), {
			windows: buildWindows(700),
		});
		expect(text).toMatch(/queue-run\.js --tsc/);
		expect(text).toContain("Windows itself has 700 MB free");
	});
});

describe("judges a part-suite on its own measured peak (#5366)", () => {
	const oneWhole = psListing(["node /r/node_modules/.bin/vitest run"]);
	const Peak: Omit<PartPeak, "kind" | "sizedBy"> = {
		p99Mb: 609,
		samples: 683,
		perFileMb: 0,
		bucket: "1",
	};
	const PeakRung = rungMb(Peak.p99Mb);
	const LadderRung = suiteRungMb(WHOLE_SUITE_WORKERS + 1);
	const Between = PeakRung + 200;
	const Named = "npm run test -- scripts/a.test.ts";

	const run = (command: string, over: Over = {}) => {
		const notes: PartAdmission[] = [];
		const peakAsked: unknown[] = [];
		const partPeak =
			over.partPeak ??
			((r: { kind: PartPeak["kind"] }) => ({
				peak: { ...Peak, kind: r.kind, sizedBy: r.kind },
			}));
		const { verdict, text } = judge(command, Between, oneWhole, {
			...over,
			partPeak: (r) => {
				peakAsked.push(r);
				return partPeak(r);
			},
			noteAdmission: (a) => notes.push(a),
		});
		return { verdict, text, notes, peakAsked };
	};

	it("sits between the two rungs, so the cases below tell them apart", () => {
		expect(PeakRung).toBeLessThan(Between);
		expect(Between).toBeLessThan(LadderRung);
	});

	it("admits a 1-file named run beside a running 5-worker suite where the ladder denies", () => {
		const { verdict, notes, peakAsked } = run(Named);
		expect(outcome(verdict)).toBe("allow");
		expect(peakAsked).toEqual([{ kind: "named", files: 1 }]);
		expect(notes).toEqual([
			{
				mode: "peak",
				kind: "named",
				sizedBy: "named",
				bucket: "1",
				p99Mb: Peak.p99Mb,
				rungMb: PeakRung,
				climbMb: 0,
				samples: Peak.samples,
				perFileMb: Peak.perFileMb,
			},
		]);
		const thin = run(Named, { partPeak: () => ({ peak: null }) });
		expect(outcome(thin.verdict)).toBe("deny");
	});

	it("denies it while a spawned neighbour's climb, every queue's, pushes it under", () => {
		const { verdict, text } = run(Named, { climb: { all: 300 } });
		expect(outcome(verdict)).toBe("deny");
		expect(gateOf(verdict)).toEqual({
			limb: "memory",
			mb: Between,
			rungMb: PeakRung,
			climbMb: 300,
			busy: WHOLE_SUITE_WORKERS,
			peak: {
				kind: "named",
				sizedBy: "named",
				bucket: "1",
				p99Mb: 609,
				samples: 683,
				perFileMb: 0,
			},
		});
		for (const figure of [
			"named part-suite of 1 file(s)",
			"683 runs in 7 days peak at 609 MB",
			`~${PeakRung} MB`,
			"less 300 MB",
		])
			expect(text).toContain(figure);
		expect(text).not.toContain("vitest worker(s) its named files");
	});

	it("names the lending kind where a touched run is charged the named runs' peak (#5994)", () => {
		const { verdict, text, notes } = run("npm run test", {
			launchWeight: { resolvedFiles: 1, wholeSlot: false },
			climb: { all: 300 },
			partPeak: (r) => ({
				peak: { ...Peak, kind: r.kind, sizedBy: "named", wrapperGapMb: 180 },
			}),
		});
		expect(notes[0]).toMatchObject({
			mode: "peak",
			kind: "touched",
			sizedBy: "named",
		});
		expect(gateOf(verdict)).toMatchObject({
			peak: { sizedBy: "named", wrapperGapMb: 180 },
		});
		expect(text).toContain(
			"charged 609 MB: the peak of 683 named runs of that size in 7 days, the higher of their p99 peak and the highest of the last 200, each of those raised 0 MB, the bucket's fitted peak per file, for every file this run has over its own (#7518), plus 180 MB its wrapper's median peak runs above theirs",
		);
	});

	it("asks the ledger for a run past 120 files rather than calling it unsized (#5994)", () => {
		const { peakAsked, notes } = run("npm run test", {
			launchWeight: { resolvedFiles: 300, wholeSlot: false },
		});
		expect(peakAsked).toEqual([{ kind: "touched", files: 300 }]);
		expect(notes[0]).toMatchObject({ mode: "peak" });
	});

	it("never charges it the ladder's off-rung climb", () => {
		const { verdict } = run(Named, { climb: { "off-rung": 5000 } });
		expect(outcome(verdict)).toBe("allow");
	});

	it("charges a touched run on touched buckets", () => {
		const { peakAsked, notes } = run("npm run test", {
			launchWeight: { resolvedFiles: 40, wholeSlot: false },
		});
		expect(peakAsked).toEqual([{ kind: "touched", files: 40 }]);
		expect(notes[0]).toMatchObject({ mode: "peak", kind: "touched" });
	});

	it.each([
		["thin", { partPeak: () => ({ peak: null }) }, false],
		["unread", { partPeak: () => ({ why: "EACCES" }) }, true],
		["tripped", { tripwire: { cause: "tripped" } }, false],
		[
			"journal-unread",
			{ tripwire: { cause: "journal-unread", why: "journalctl: exit 1" } },
			true,
		],
	] as const)(
		"falls back to the ladder where %s, recording the cause",
		(cause, over, logged) => {
			const { verdict, notes } = run(Named, over as Over);
			expect(outcome(verdict)).toBe("deny");
			expect(gateOf(verdict)).toMatchObject({ rungMb: LadderRung });
			expect(gateOf(verdict)).not.toHaveProperty("peak");
			expect(notes).toEqual([
				{
					mode: "ladder",
					cause,
					kind: "named",
					bucket: "1",
					rungMb: LadderRung,
					climbMb: 0,
				},
			]);
			expect(readRecords().includes("judged on the ladder")).toBe(logged);
		},
	);

	it("reads no ledger while the wire is tripped", () => {
		const { peakAsked } = run(Named, { tripwire: { cause: "tripped" } });
		expect(peakAsked).toEqual([]);
	});

	it("judges a bare touched run, its selection unresolved, on the ladder", () => {
		const { notes, peakAsked } = run("npm run test");
		expect(peakAsked).toEqual([]);
		expect(notes[0]).toMatchObject({ mode: "ladder", cause: "unsized" });
	});

	it("judges a part-suite of neither kind, a --changed one, on the ladder, its kind untold", () => {
		const { notes, peakAsked } = run(
			"npm run test -- --changed HEAD~1 scripts/a.test.ts",
		);
		expect(peakAsked).toEqual([]);
		expect(notes[0]).toMatchObject({ mode: "ladder", cause: "untold" });
		expect(notes[0]).not.toHaveProperty("kind");
	});

	it("judges an --adopt run, which routes as named but the ledger records as adopt, on the ladder, its kind untold", () => {
		const { notes, peakAsked } = run(
			"npm run test -- --adopt scripts/a.test.ts",
			{ launchWeight: { resolvedFiles: 1, wholeSlot: false } },
		);
		expect(peakAsked).toEqual([]);
		expect(notes[0]).toMatchObject({ mode: "ladder", cause: "untold" });
	});

	it("leaves a whole suite on the ladder, unasked", () => {
		const { verdict, notes, peakAsked } = run("npm run test -- --full=flag", {
			ps: psWith(0),
			mb: 2000,
		});
		expect(peakAsked).toEqual([]);
		expect(notes).toEqual([]);
		expect(gateOf(verdict)).toMatchObject({
			rungMb: suiteRungMb(WHOLE_SUITE_WORKERS),
		});
	});

	it("agrees between a direct launch and the queue's poll", () => {
		const polled = (climb: number) =>
			run(Named, {
				launchWeight: { resolvedFiles: 1, wholeSlot: false },
				climb: { all: climb },
			});
		const direct = (climb: number) => run(Named, { climb: { all: climb } });
		for (const climb of [0, 300]) {
			expect(gateOf(polled(climb).verdict)).toEqual(
				gateOf(direct(climb).verdict),
			);
			expect(polled(climb).notes).toEqual(direct(climb).notes);
		}
	});
});

describe("charges a part-suite no more than its repo's measured whole-run peak (#5802)", () => {
	const oneWhole = psListing(["node /r/node_modules/.bin/vitest run"]);
	const Unsized = { resolvedFiles: null, wholeSlot: false };
	const DesignVaultPeak = 2340;
	const CapRung = rungMb(DesignVaultPeak);
	const LadderRung = suiteRungMb(WHOLE_SUITE_WORKERS * 2);
	const Between = CapRung + 200;
	const run = (over: Over = {}) => {
		const notes: PartAdmission[] = [];
		const { verdict, text } = judge("npm run test", Between, oneWhole, {
			launchWeight: Unsized,
			runCapMb: DesignVaultPeak,
			noteAdmission: (a) => notes.push(a),
			...over,
		});
		return { verdict, text, notes };
	};

	it("sits between the two rungs, so the cases below tell them apart", () => {
		expect(CapRung).toBeLessThan(Between);
		expect(Between).toBeLessThan(LadderRung);
	});

	it("admits a design-vault part-suite at its measured peak with the ladder's rung unmet", () => {
		const { verdict, notes } = run();
		expect(outcome(verdict)).toBe("allow");
		expect(notes).toEqual([
			{
				mode: "ladder",
				cause: "unsized",
				kind: "touched",
				rungMb: CapRung,
				climbMb: 0,
				capMb: DesignVaultPeak,
			},
		]);
		expect(outcome(run({ runCapMb: undefined }).verdict)).toBe("deny");
	});

	it("charges it every neighbour's climb, as a measured peak is, naming the cap", () => {
		const { verdict, text } = run({ climb: { all: 300, "off-rung": 0 } });
		expect(gateOf(verdict)).toMatchObject({
			limb: "memory",
			rungMb: CapRung,
			climbMb: 300,
		});
		expect(text).toContain(
			`no more than a measured peak of ${DesignVaultPeak} MB (#5802, #8530)`,
		);
	});

	it("keeps the ladder's rung while the peak tripwire is tripped or blind", () => {
		for (const tripwire of [
			{ cause: "tripped" as const },
			{ cause: "journal-unread" as const, why: "journalctl: exit 1" },
		]) {
			const { verdict, notes } = run({ tripwire });
			expect(outcome(verdict)).toBe("deny");
			expect(notes[0]).toMatchObject({ cause: tripwire.cause });
			expect(notes[0]).not.toHaveProperty("capMb");
		}
	});

	it("reads no tripwire for an unsized run offered no cap", () => {
		const { notes } = run({
			runCapMb: undefined,
			tripwire: { cause: "tripped" },
		});
		expect(notes[0]).toMatchObject({ cause: "unsized" });
	});

	it("keeps the ladder's rung where it is the lower", () => {
		const { verdict, notes } = run({ ps: psWith(0), mb: 1000 });
		expect(gateOf(verdict)).toMatchObject({
			rungMb: suiteRungMb(WHOLE_SUITE_WORKERS),
		});
		expect(notes[0]).not.toHaveProperty("capMb");
	});
});

describe("charges a queued whole non-vitest run no more than its repo's measured whole-run peak (#5877)", () => {
	// measured, lucmoseley/health-and-fitness#318
	const HealthPeak = 550;
	const CapRung = rungMb(HealthPeak);
	const Between = CapRung + 200;
	const run = (over: Over = {}) => {
		const notes: PartAdmission[] = [];
		const { verdict } = judge("npm run test", Between, psWith(0), {
			runCapMb: HealthPeak,
			noteAdmission: (a) => notes.push(a),
			...over,
		});
		return { verdict, notes };
	};

	it("admits the bare launch queue-run.js asks about at the repo's peak with the vitest rung unmet", () => {
		expect(Between).toBeLessThan(suiteRungMb(WHOLE_SUITE_WORKERS));
		const { verdict, notes } = run();
		expect(outcome(verdict)).toBe("allow");
		expect(notes[0]).toMatchObject({
			cause: "unsized",
			rungMb: CapRung,
			capMb: HealthPeak,
		});
		expect(outcome(run({ runCapMb: undefined }).verdict)).toBe("deny");
	});
});

describe("judges a launch whose caller judged its memory on the other limbs (#8558)", () => {
	const Short = { state: "fresh", mb: 700, ageS: 0 } as const;
	const run = (over: Over = {}) =>
		judge("npm run test", 1, psWith(0), { memoryJudged: true, ...over })
			.verdict;

	it("holds it on no memory rung", () => {
		expect(outcome(run())).toBe("allow");
		expect(gateOf(run({ memoryJudged: false }))).toMatchObject({
			limb: "memory",
		});
	});

	it("holds it on Windows' memory, past the ladder's last rung too", () => {
		for (const over of [
			{},
			{ ps: psWith(NEIGHBOURS_PAST_LADDER), mb: ROOMY_MB },
		])
			expect(gateOf(run({ ...over, windows: Short }))).toMatchObject({
				limb: "windows",
			});
	});

	it("holds a whole run on the count", () => {
		pkg = { test: "vitest run" };
		expect(gateOf(run({ ps: psWith(1) }))).toEqual({ limb: "count" });
	});
});

describe("its deliberate limits", () => {
	it("judges `npm test -- --watch` as a one-shot, on the script name alone", () => {
		expect(readDenyReason("npm test -- --watch", 1000).split("\n")[0]).toBe(
			"Run instead: npm test -- --watch --queue",
		);
	});
});

describe("names the timeout its corrected launch needs (#8743)", () => {
	beforeEach(() => {
		pkg = {
			test: "node scripts/run-vitest.js",
			"test:changed": "node scripts/run-vitest.js --changed",
			"test:py": "node scripts/run-pytest.js",
			"test:watch": "vitest",
		};
	});

	const firstLine = (command: string) =>
		readDenyReason(command, 100, NEIGHBOURS_AT_CAP).split("\n")[0] ?? "";

	const parseRefusal = (command: string) => {
		const first = firstLine(command);
		const match = first.match(
			/^Run (?:instead|the command with this launch in place of its own)(, [^`]*`[^`]*`)?: `?(.+?)`?$/,
		);
		if (!match) throw new Error(`no launch handed back: ${first}`);
		const [, how = "", fix = ""] = match;
		const typed = command.replace(/^.*(?:&&|;) | && pytest -x$/g, "");
		const at = command.lastIndexOf(typed);
		return {
			how,
			corrected: command.slice(0, at) + fix + command.slice(at + typed.length),
		};
	};

	const timeoutDeny = (command: string, timeout: number) =>
		denyOf(
			judgeTimeout(command, {
				...harness({}),
				env: {},
				session: "s",
				exists: () => false,
				isFile: () => false,
				input: { command, timeout },
			}),
		);

	it.each([
		"npm test",
		"npm t",
		"npm run test",
		"npm run test -- --changed",
		"npm run test:changed",
		"npm run test:py -- scripts",
		"node scripts/run-vitest.js",
		"node scripts/run-pytest.js scripts",
		"cd /repo && npm test",
		"pytest -x",
		"python3 -m pytest -x",
		"node --test",
		"which pytest && pytest",
		"cat pytest.ini; pytest",
		'git commit -m "fix; pytest" && pytest',
	])("%s: the corrected launch passes the timeout guard", (command) => {
		const { how, corrected } = parseRefusal(command);

		expect(how).toBe(FG);
		expect(timeoutDeny(corrected, 600_000)).toContain("timeout: 15000");
		expect(timeoutDeny(corrected, 15_000)).toBeUndefined();
	});

	it.each([
		"npm run test -- --full=cause",
		"WFC_TEST_TIMEOUT=1 npm test",
		"npm test && pytest -x",
	])("%s: names no timeout", (command) => {
		expect(parseRefusal(command).how).toBe("");
	});

	it("npm run test:watch: names no timeout", () => {
		expect(firstLine("npm run test:watch")).toContain(
			"a watcher never finishes",
		);
		expect(firstLine("npm run test:watch")).not.toContain("timeout:");
	});
});
