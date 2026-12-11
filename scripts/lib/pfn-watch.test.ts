// @vitest-environment node
import { describe, expect, it } from "vitest";
import { noop } from "./noop.js";
import { type Dump, type Ports, runWatch } from "./pfn-watch.mts";

const TASK = "PFN watch live dump";
const buildDump = (name: string, state: Dump["state"]): Dump => ({
	name,
	state,
});

const fakePorts = (
	over: Partial<Ports> & { dumps?: Dump[]; log?: string[] } = {},
) => {
	const dumps = over.dumps ?? [];
	const log = over.log ?? [];
	const events: string[] = [];
	let clock = 0;
	const ports: Ports = {
		now: () => clock,
		sleep: (ms) => {
			clock += ms;
		},
		readLog: () => `\uFEFF${log.join("\r\n")}`,
		startTask: (name) => {
			events.push(`start ${name}`);
			log.push("2026-12-11T12:00:00 ok path=C:\\x\\watch-1.dmp bytes=9");
			dumps.push(buildDump("watch-1.dmp", "unscanned"));
			return null;
		},
		listDumps: () => dumps.map((x) => ({ ...x })),
		scan: (name) => {
			events.push(`scan ${name}`);
			const x = dumps.find((y) => y.name === name);
			if (x) x.state = "clean";
			return { flagged: 0, report: "report", seconds: 14 };
		},
		markFailed: (name, why) => {
			events.push(`failed ${name} ${why}`);
			const x = dumps.find((y) => y.name === name);
			if (x) x.state = "failed";
		},
		saveEvidence: (name) => {
			events.push(`evidence ${name}`);
			return "copied";
		},
		remove: (name) => {
			events.push(`remove ${name}`);
			dumps.splice(
				dumps.findIndex((y) => y.name === name),
				1,
			);
		},
		lastRecord: () => null,
		record: (line) => events.push(`record ${line}`),
		post: (body) => {
			events.push(`post ${body}`);
			return null;
		},
		say: noop,
		...over,
	};
	return { ports, events, dumps };
};

const removedAfter = (dumps: Dump[]) => {
	const { ports, events } = fakePorts({ dumps });
	runWatch(ports);
	return events.filter((e) => e.startsWith("remove ")).map((e) => e.slice(7));
};

describe("retention", () => {
	it("keeps the newest 3 clean dumps and deletes older clean ones", () => {
		expect(
			removedAfter([
				buildDump("watch-0a", "clean"),
				buildDump("watch-0b", "clean"),
				buildDump("watch-0c", "clean"),
				buildDump("watch-0e", "clean"),
			]),
		).toEqual(["watch-0a", "watch-0b"]);
	});

	it("keeps every dirty dump and the clean dump before each, and deletes a repeat", () => {
		expect(
			removedAfter([
				buildDump("watch-0a", "clean"),
				buildDump("watch-0b", "clean"),
				buildDump("watch-0c", "dirty"),
				buildDump("watch-0e", "repeat"),
				buildDump("watch-0f", "clean"),
				buildDump("watch-0g", "clean"),
				buildDump("watch-0h", "clean"),
			]),
		).toEqual(["watch-0a", "watch-0e", "watch-0f"]);
	});

	it("keeps the first and newest dump of a failed run with the clean dump before it", () => {
		const { ports, events } = fakePorts({
			dumps: [
				buildDump("watch-0a", "clean"),
				buildDump("watch-0b", "clean"),
				buildDump("watch-0c", "failed"),
				buildDump("watch-0e", "failed"),
				buildDump("watch-0f", "failed"),
			],
		});
		ports.scan = () => {
			throw new Error("ENOMEM");
		};
		runWatch(ports);
		expect(events.filter((e) => e.startsWith("remove "))).toEqual([
			"remove watch-0e",
			"remove watch-0f",
		]);
	});
});

describe("runWatch", () => {
	it("starts the task, scans the new dump and prunes to three clean", () => {
		const { ports, events } = fakePorts({
			dumps: [
				buildDump("watch-0a.dmp", "clean"),
				buildDump("watch-0b.dmp", "clean"),
				buildDump("watch-0c.dmp", "clean"),
			],
		});
		expect(runWatch(ports)).toBe(0);
		expect(events).toEqual([
			`start ${TASK}`,
			"scan watch-1.dmp",
			"remove watch-0a.dmp",
			"record 1970-01-01T00:00:00.000Z clean",
		]);
	});

	it("on a dirty scan copies the evidence and posts the report", () => {
		const { ports, events, dumps } = fakePorts();
		ports.scan = (name) => {
			const x = dumps.find((y) => y.name === name);
			if (x) x.state = "dirty";
			return { flagged: 1, report: "**PFN scan**", seconds: 14 };
		};
		expect(runWatch(ports)).toBe(0);
		expect(events).toEqual([
			`start ${TASK}`,
			"evidence watch-1.dmp",
			"post **PFN scan**\n\ncopied (#7712's PFN watch)",
			"record 1970-01-01T00:00:00.000Z dirty watch-1.dmp",
		]);
	});

	it("marks a failed scan, keeps that dump, and posts once until a run succeeds", () => {
		const first = fakePorts();
		first.ports.scan = () => {
			throw new Error("ENOMEM");
		};
		expect(runWatch(first.ports)).toBe(1);
		expect(first.events.filter((e) => e.startsWith("post"))).toHaveLength(1);
		expect(first.events).toContain("failed watch-1.dmp ENOMEM");
		expect(first.dumps).toEqual([buildDump("watch-1.dmp", "failed")]);

		const again = fakePorts({
			lastRecord: () => "2026-12-11T10:00:00.000Z failed the PFN scan failed",
		});
		again.ports.scan = () => {
			throw new Error("ENOMEM");
		};
		expect(runWatch(again.ports)).toBe(1);
		expect(again.events.some((e) => e.startsWith("post"))).toBe(false);
	});

	it("retries a dump whose earlier scan failed", () => {
		const { ports, events } = fakePorts({
			dumps: [buildDump("watch-0.dmp", "failed")],
		});
		expect(runWatch(ports)).toBe(0);
		expect(events.filter((e) => e.startsWith("scan"))).toEqual([
			"scan watch-0.dmp",
			"scan watch-1.dmp",
		]);
	});

	it("reports a failed dump from its dumps.log line", () => {
		const log: string[] = [];
		const { ports, events } = fakePorts({
			log,
			startTask: () => {
				log.push("2026-12-11T12:00:00 failed step=dump status=0xC0000240");
				return null;
			},
		});
		expect(runWatch(ports)).toBe(1);
		expect(events.at(-2)).toBe(
			"record 1970-01-01T00:00:00.000Z failed the live dump failed: `2026-12-11T12:00:00 failed step=dump status=0xC0000240`",
		);
		expect(events.at(-1)).toContain("post **The PFN watch run failed**");
	});

	it("gives up waiting on dumps.log after 30 min", () => {
		const { ports, events } = fakePorts({ startTask: () => null });
		expect(runWatch(ports)).toBe(1);
		expect(events).toContain(
			`record 1970-01-01T00:30:00.000Z failed '${TASK}' wrote nothing to dumps.log in 30 min`,
		);
	});

	it("reports a task that would not start", () => {
		const { ports, events } = fakePorts({ startTask: () => "access denied" });
		expect(runWatch(ports)).toBe(1);
		expect(events[0]).toBe(
			`record 1970-01-01T00:00:00.000Z failed could not start '${TASK}': access denied`,
		);
	});
});
