// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import {
	beat,
	begin,
	enter,
	INFLIGHT_ENV,
	lastBeat,
	leave,
	read,
	readRecord,
	schedule,
	tearingDown,
} from "./test-inflight.js";

let root: string;
let sharedDir: string;
let shared: string;

const FOREIGN = [{ module: "/other/live.test.ts", stage: "loading" }];

const recordAt = (r: string) =>
	path.join(r, ".claude", "tmp", "markers", ".test-inflight.json");

beforeAll(() => {
	sharedDir = fs.mkdtempSync(path.join(os.tmpdir(), "wfc-inflight-live-"));
	shared = path.join(sharedDir, "live.json");
	fs.writeFileSync(shared, `${JSON.stringify(FOREIGN)}\n`);
});

beforeEach(() => {
	vi.stubEnv(INFLIGHT_ENV, shared);
	vi.stubEnv(INFLIGHT_ENV, undefined);
	root = fs.mkdtempSync(path.join(os.tmpdir(), "wfc-inflight-"));
	begin(root);
});

afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

afterAll(() => {
	fs.rmSync(sharedDir, { recursive: true, force: true });
});

describe("what a reader outside the process sees", () => {
	it("names a module that entered and never left", () => {
		enter(root, "/repo/a.test.ts", "loading");

		expect(read(root)).toEqual([
			{ module: "/repo/a.test.ts", stage: "loading" },
		]);
	});

	it("drops a module that finished", () => {
		enter(root, "/repo/a.test.ts", "loading");
		leave(root, "/repo/a.test.ts");

		expect(read(root)).toEqual([]);
	});

	it("holds the several a worker pool has open at once", () => {
		enter(root, "/repo/a.test.ts", "loading");
		enter(root, "/repo/b.test.ts", "loading");
		leave(root, "/repo/a.test.ts");

		expect(read(root)).toEqual([
			{ module: "/repo/b.test.ts", stage: "loading" },
		]);
	});

	it("keeps a collected module open, at its new stage", () => {
		enter(root, "/repo/a.test.ts", "loading");
		enter(root, "/repo/a.test.ts", "running its tests");

		expect(read(root)).toEqual([
			{ module: "/repo/a.test.ts", stage: "running its tests" },
		]);
	});

	it("starts each run empty, so no reader meets the last run's leftovers", () => {
		enter(root, "/repo/stale.test.ts", "loading");
		begin(root);

		expect(read(root)).toEqual([]);
	});

	it("lists the modules that finished, and starts each run with none", () => {
		enter(root, "/repo/a.test.ts", "loading");
		enter(root, "/repo/b.test.ts", "loading");
		leave(root, "/repo/a.test.ts");

		expect(readRecord(recordAt(root))).toEqual({
			open: [{ module: "/repo/b.test.ts", stage: "loading" }],
			finished: ["/repo/a.test.ts"],
			scheduled: null,
			teardown: null,
		});

		begin(root);

		expect(readRecord(recordAt(root)).finished).toEqual([]);
	});

	it("moves the record's mtime on a beat, and leaves its content alone", () => {
		enter(root, "/repo/a.test.ts", "loading");
		const file = recordAt(root);
		const past = new Date(Date.now() - 60_000);
		fs.utimesSync(file, past, past);
		const before = fs.readFileSync(file, "utf8");

		beat(root);

		expect(lastBeat(file)).toBeGreaterThan(past.getTime() + 30_000);
		expect(fs.readFileSync(file, "utf8")).toBe(before);
	});

	it("names the teardown step once the summary is out, keeping what finished (#7658)", () => {
		vi.stubEnv(INFLIGHT_ENV, recordAt(root));
		enter(root, "/repo/a.test.ts", "loading");
		leave(root, "/repo/a.test.ts");

		tearingDown(root, "recording pass-store rows");

		expect(readRecord(recordAt(root))).toMatchObject({
			open: [],
			finished: ["/repo/a.test.ts"],
			teardown: "recording pass-store rows",
		});
	});

	it("removes the record at teardown where no wrapper named one, as nothing watches it", () => {
		enter(root, "/repo/a.test.ts", "loading");

		tearingDown(root, "closing");

		expect(fs.existsSync(recordAt(root))).toBe(false);
	});

	it("reads a record written before any teardown as not tearing down", () => {
		enter(root, "/repo/a.test.ts", "loading");

		expect(readRecord(recordAt(root)).teardown).toBeNull();
	});
});

describe("which record a case actually touches", () => {
	it("writes under its own root while the wrapper's record is named", () => {
		enter(root, "/repo/a.test.ts", "loading");

		expect(JSON.parse(fs.readFileSync(recordAt(root), "utf8")).open).toEqual([
			{ module: "/repo/a.test.ts", stage: "loading" },
		]);
		expect(JSON.parse(fs.readFileSync(shared, "utf8"))).toEqual(FOREIGN);
	});

	it("still prefers the file the environment names, as the real run needs", () => {
		const named = path.join(root, "named.json");
		vi.stubEnv(INFLIGHT_ENV, named);

		enter(root, "/repo/a.test.ts", "loading");

		expect(JSON.parse(fs.readFileSync(named, "utf8")).open).toEqual([
			{ module: "/repo/a.test.ts", stage: "loading" },
		]);
	});
});

describe("it never costs the run", () => {
	it("survives a root it cannot write to", () => {
		const blocked = path.join(root, "not-a-dir");
		fs.writeFileSync(blocked, "x");

		expect(() => begin(blocked)).not.toThrow();
		expect(() => enter(blocked, "/repo/a.test.ts", "loading")).not.toThrow();
		expect(() => leave(blocked, "/repo/a.test.ts")).not.toThrow();
		expect(() => beat(blocked)).not.toThrow();
		expect(() => tearingDown(blocked, "closing")).not.toThrow();
	});

	it("reads an absent record's beat as never", () => {
		expect(lastBeat(path.join(root, "absent.json"))).toBe(0);
	});

	it("reads a corrupt record as no record, rather than throwing at the reader", () => {
		fs.writeFileSync(recordAt(root), "{ not json");

		expect(read(root)).toEqual([]);
	});

	it("reads an object as no record rather than indexing it", () => {
		fs.writeFileSync(recordAt(root), '{"module":"a"}');

		expect(read(root)).toEqual([]);
	});

	it("records the run's schedule, and starts each run with none", () => {
		schedule(root, ["/repo/a.test.ts", undefined, "/repo/b.test.ts"]);

		expect(readRecord(recordAt(root)).scheduled).toEqual([
			"/repo/a.test.ts",
			"/repo/b.test.ts",
		]);

		begin(root);

		expect(readRecord(recordAt(root)).scheduled).toBeNull();
	});

	it("reads a record with no schedule as none recorded, never as an empty one", () => {
		fs.writeFileSync(recordAt(root), '{"open":[],"finished":[]}');

		expect(readRecord(recordAt(root)).scheduled).toBeNull();
	});

	it("reads an absent file as no record", () => {
		fs.rmSync(recordAt(root));

		expect(read(root)).toEqual([]);
	});

	it("ignores a module with no id at all", () => {
		enter(root, undefined, "loading");
		leave(root, undefined);

		expect(read(root)).toEqual([]);
	});
});
