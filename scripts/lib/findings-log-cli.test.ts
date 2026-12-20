import { describe, expect, it } from "vitest";
import {
	type LogEvent,
	readSubsystemMap,
	type Sighting,
} from "./findings-log.mts";
import { runFindingsLog } from "./findings-log-cli.mts";
import {
	buildPassedVet,
	memoryFindingsStore,
} from "./findings-log-store-fake.ts";

type CliPorts = Parameters<typeof runFindingsLog>[1];

const NOW = Date.parse("2026-12-15T12:00:00Z");
const PRINT = "scripts/lib/shell-parse.js read-cwd defect";
const daysAgo = (n: number) => new Date(NOW - n * 86_400_000).toISOString();

const buildSighting = (n: number): Sighting => ({
	type: "sighting",
	fingerprint: PRINT,
	subsystem: "shell-parse",
	title: `shell-parse drops the cwd, take ${n}`,
	body: `Seen ${n}.`,
	labels: ["takes:implement", "origin:found-in-passing"],
	declared: null,
	session: null,
	source: null,
	time: daysAgo(10 - n),
});

interface Issue {
	state: "OPEN" | "CLOSED";
	stateReason?: string;
	closedAt?: string;
	title?: string;
	body?: string;
	createdAt?: string;
	labels?: { name: string }[];
	comments?: { body: string }[];
}

function setUp(
	seed: LogEvent[] = [],
	issues: Record<number, Issue> = {},
	vet: CliPorts["vet"] = buildPassedVet,
	listFails = false,
) {
	const findings = memoryFindingsStore(seed);
	const calls: string[][] = [];
	let next = 900;
	const ports: CliPorts = {
		store: findings.store,
		repo: "o/r",
		now: () => NOW,
		vet,
		session: "s-1",
		tracked: () => new Set(["scripts/lib/shell-parse.js"]),
		subsystems: readSubsystemMap,
		appendSignature: () => undefined,
		gh: (args) => {
			calls.push(args);
			const [, verb, n] = args;
			if (verb === "create") return `https://github.com/o/r/issues/${next++}\n`;
			if (verb === "close") return "";
			const issue = issues[Number(n)];
			if (verb === "view" && issue) return JSON.stringify(issue);
			if (verb === "list" && !listFails)
				return JSON.stringify(
					Object.entries(issues).map(([k, v]) => ({ number: Number(k), ...v })),
				);
			throw new Error(`gh: no fake for ${args.join(" ")}`);
		},
	};
	const run = (...argv: string[]) => runFindingsLog(argv, ports);
	return { run, calls, events: findings.events };
}

describe("findings-log.mts show", () => {
	it("lists a fingerprint's sightings, normalising the key it is given", () => {
		const { run } = setUp([buildSighting(1), buildSighting(2)]);
		const out = run("show", "scripts/lib/shell-parse.js", "readCwd", "defect");
		expect(out.code).toBe(0);
		expect(out.stdout).toContain(
			`\`${PRINT}\`: 2 sightings in 28 days, 2 counted toward promotion.`,
		);
		expect(out.stdout).toContain("take 2");
	});

	it("refuses a key that is no fingerprint", () => {
		const out = setUp().run("show", "scripts/lib/shell-parse.js", "vibes");
		expect(out.code).toBe(2);
		expect(out.stderr).toMatch(/is not a fingerprint/);
	});
});

describe("findings-log.mts digest", () => {
	it("records a tracker close, makes a missing promotion and reports both, then marks the digest", () => {
		const other = "scripts/lib/shell-parse.js heredoc defect";
		const { run, events, calls } = setUp(
			[
				buildSighting(1),
				buildSighting(2),
				buildSighting(3),
				{
					type: "promoted",
					kind: "instance",
					fingerprint: other,
					ticket: 40,
					time: daysAgo(5),
				},
			],
			{
				40: {
					state: "CLOSED",
					stateReason: "NOT_PLANNED",
					closedAt: daysAgo(1),
				},
			},
		);
		const out = run("digest");
		expect(out.code).toBe(0);
		expect(out.stdout).toContain("#40: closed not-planned on the tracker");
		expect(out.stdout).toContain(`Promoted: #900 — promoted \`${PRINT}\``);
		expect(out.stdout).toContain(`- \`${PRINT}\` — 3 (open #900)`);
		expect(calls.filter((c) => c[1] === "create")).toHaveLength(1);
		expect(events).toContainEqual(
			expect.objectContaining({
				type: "closed",
				fingerprint: other,
				ticket: 40,
				reason: "not-planned",
			}),
		);
		expect(events.at(-1)).toMatchObject({ type: "digested" });
		const again = run("digest");
		expect(again.stdout).toMatch(
			/Promotions since the last digest \([^)]+\):\n- none/,
		);
		expect(calls.filter((c) => c[1] === "create")).toHaveLength(1);
	});
});

describe("findings-log.mts digest, reading a close reason", () => {
	it("records a promoted ticket closed as a duplicate as not planned", () => {
		const { run, events } = setUp(
			[
				{
					type: "promoted",
					kind: "instance",
					fingerprint: PRINT,
					ticket: 40,
					time: daysAgo(5),
				},
			],
			{
				40: { state: "CLOSED", stateReason: "DUPLICATE", closedAt: daysAgo(1) },
			},
		);
		expect(run("digest").stdout).toContain("#40: closed not-planned");
		expect(events).toContainEqual(
			expect.objectContaining({
				type: "closed",
				ticket: 40,
				reason: "not-planned",
			}),
		);
	});
});

describe("findings-log.mts digest, reconciling a class ticket (#8166)", () => {
	const members = [PRINT, "scripts/lib/shell-parse.js heredoc defect"];
	const classTicket = (comments: { body: string }[]) =>
		setUp(
			[
				{
					type: "promoted",
					kind: "cluster",
					subsystem: "shell-parse",
					fingerprints: members,
					ticket: 41,
					time: daysAgo(5),
				},
			],
			{
				41: {
					state: "CLOSED",
					stateReason: "NOT_PLANNED",
					closedAt: daysAgo(1),
					comments,
				},
			},
		);
	const closedKeys = (events: LogEvent[]) =>
		events.flatMap((e) =>
			e.type === "closed"
				? [e.on === "subsystem" ? e.subsystem : e.fingerprint]
				: [],
		);

	it("closes the subsystem only where a comment says not a class", () => {
		const { run, events } = classTicket([
			{ body: "**Not a class:** the members share only a glob." },
		]);
		expect(run("digest").code).toBe(0);
		expect(closedKeys(events)).toEqual(["shell-parse"]);
	});

	it("reads the line in any case, its colon inside or outside the bold", () => {
		const { run, events } = classTicket([
			{ body: "**not a class**: no source." },
		]);
		expect(run("digest").code).toBe(0);
		expect(closedKeys(events)).toEqual(["shell-parse"]);
	});

	it("reads only the last comment, the resolution", () => {
		const { run, events } = classTicket([
			{ body: "**Not a class:** maybe?" },
			{ body: "Declined as a class." },
		]);
		expect(run("digest").code).toBe(0);
		expect(closedKeys(events)).toEqual(["shell-parse", ...members]);
	});

	it("reads the resolution past sightings posted after the close", () => {
		const { run, events } = classTicket([
			{ body: "**Not a class:** the members share only a glob." },
			{ body: "**Sighting:** shell-parse drops a cwd\n\nThe cwd is lost." },
		]);
		expect(run("digest").code).toBe(0);
		expect(closedKeys(events)).toEqual(["shell-parse"]);
	});

	it("closes the subsystem and every member otherwise", () => {
		const { run, events } = classTicket([{ body: "Declined." }]);
		expect(run("digest").code).toBe(0);
		expect(closedKeys(events)).toEqual(["shell-parse", ...members]);
	});

	it("counts a sighting posted on it once it closes as not a class (#8325)", () => {
		const { run, events } = classTicket([
			{ body: "**Not a class:** the members share only a glob." },
		]);
		events.push({ ...buildSighting(7), postedOn: 41 });
		expect(run("digest").code).toBe(0);
		expect(run("show", ...PRINT.split(" ")).stdout).toContain(
			"1 sighting in 28 days, 1 counted",
		);
	});

	it("leaves a sighting posted on it uncounted once it closes otherwise (#8325)", () => {
		const { run, events } = classTicket([{ body: "Declined." }]);
		events.push({ ...buildSighting(7), postedOn: 41 });
		expect(run("digest").code).toBe(0);
		expect(run("show", ...PRINT.split(" ")).stdout).toContain(
			"1 sighting in 28 days, 0 counted",
		);
	});
});

describe("findings-log.mts digest, past a refused promotion (#8146)", () => {
	it("makes every other missing promotion where one fails a filing's check", () => {
		const other = "scripts/lib/shell-parse.js heredoc defect";
		const seed = [1, 2, 3].flatMap((n) => [
			buildSighting(n),
			{ ...buildSighting(n), fingerprint: other, title: `heredoc ${n}` },
		]);
		const { run, calls } = setUp(seed, {}, (d) => ({
			refusal: d.author?.fingerprint === PRINT ? "the body fails" : null,
			body: d.body,
		}));
		const out = run("digest");
		expect(out.stdout).toContain("fails a check a filed ticket meets");
		expect(out.stdout).toContain("Promoted: #900");
		expect(calls.filter((c) => c[1] === "create")).toHaveLength(1);
	});
});

describe("findings-log.mts digest, past an expired promotion intent (#8149)", () => {
	const intentAt = new Date(NOW - 31 * 60_000).toISOString();
	const intent: LogEvent = {
		type: "promoting",
		on: "fingerprint",
		fingerprint: PRINT,
		token: "killed-session",
		time: intentAt,
	};
	const sightings = [buildSighting(1), buildSighting(2), buildSighting(3)];

	it("records the ticket the intent already made and creates none", () => {
		const { run, calls, events } = setUp([...sightings, intent], {
			77: {
				state: "OPEN",
				createdAt: new Date(NOW - 30 * 60_000).toISOString(),
				body: `Seen 3.\n\n## Sightings\n\n**Fingerprint:** \`${PRINT}\`\n`,
			},
		});
		const out = run("digest");
		expect(out.code).toBe(0);
		expect(calls.filter((c) => c[1] === "create")).toHaveLength(0);
		expect(events).toContainEqual(
			expect.objectContaining({
				type: "promoted",
				kind: "instance",
				fingerprint: PRINT,
				ticket: 77,
			}),
		);
		expect(out.stdout).toContain("#77");
		expect(run("digest").stdout).toMatch(
			/Promotions found missing and made now:\n- none/,
		);
		expect(calls.filter((c) => c[1] === "create")).toHaveLength(0);
	});

	it("creates the ticket where the tracker holds none since the intent, settling the intent", () => {
		const { run, calls, events } = setUp([...sightings, intent], {
			60: {
				state: "OPEN",
				createdAt: daysAgo(2),
				body: `**Fingerprint:** \`${PRINT}\`\n`,
			},
			61: {
				state: "OPEN",
				createdAt: new Date(NOW - 10 * 60_000).toISOString(),
				body: `**Fingerprint:** \`${PRINT.replace("read-cwd", "heredoc")}\`\n`,
			},
		});
		run("digest");
		expect(calls.filter((c) => c[1] === "create")).toHaveLength(1);
		expect(events).toContainEqual(
			expect.objectContaining({ type: "abandoned", token: "killed-session" }),
		);
		expect(events).toContainEqual(
			expect.objectContaining({ type: "promoted", ticket: 900 }),
		);
	});

	it("creates nothing where the tracker cannot be read", () => {
		const { run, calls, events } = setUp(
			[...sightings, intent],
			{},
			buildPassedVet,
			true,
		);
		const out = run("digest");
		expect(calls.filter((c) => c[1] === "create")).toHaveLength(0);
		expect(out.stdout).toContain("not created");
		expect(events).not.toContainEqual(
			expect.objectContaining({ type: "abandoned", token: "killed-session" }),
		);
	});
});

describe("findings-log.mts adopt", () => {
	const open: Issue = {
		state: "OPEN",
		title: "shell-parse drops the cwd",
		body: "Old ticket.",
		createdAt: daysAgo(3),
		labels: [{ name: "origin:found-in-passing" }],
	};
	const flags = [
		"--fingerprint-file",
		"scripts/lib/shell-parse.js",
		"--fingerprint-check",
		"read-cwd",
		"--fingerprint-kind",
		"defect",
	];

	it("logs an adopted sighting dated from the issue's creation and closes it as not planned", () => {
		const { run, events, calls } = setUp([], { 77: open });
		const out = run("adopt", "77", ...flags);
		expect(out.code).toBe(0);
		expect(events).toContainEqual(
			expect.objectContaining({
				type: "adopted",
				fingerprint: PRINT,
				source: 77,
				time: open.createdAt,
			}),
		);
		const close = calls.find((c) => c[1] === "close");
		expect(close).toEqual(expect.arrayContaining(["77", "not planned"]));
		expect(close?.at(-1)).toContain(`\`${PRINT}\``);
		expect(out.stdout).toContain("#77: closed as not planned");
	});

	it("promotes when the adopted sighting is the third", () => {
		const { run, calls } = setUp([buildSighting(1), buildSighting(2)], {
			77: open,
		});
		expect(run("adopt", "77", ...flags).stdout).toContain("Promoted: #900");
		expect(calls.filter((c) => c[1] === "create")).toHaveLength(1);
	});

	it("refuses an issue it cannot read whole, logging nothing", () => {
		const { createdAt: _dropped, ...partial } = open;
		const { run, events } = setUp([], { 77: partial });
		const out = run("adopt", "77", ...flags);
		expect(out.code).toBe(1);
		expect(out.stderr).toContain("field createdAt is not a string");
		expect(events).toHaveLength(0);
	});

	it("refuses a closed issue and a bad fingerprint, logging nothing", () => {
		const { run, events } = setUp([], {
			78: { ...open, state: "CLOSED" },
			77: open,
		});
		expect(run("adopt", "78", ...flags).stderr).toContain("#78 is not open");
		expect(
			run("adopt", "77", ...flags.slice(0, 4), "--fingerprint-kind", "nope")
				.stderr,
		).toContain("is not a kind");
		expect(events).toHaveLength(0);
	});
});
