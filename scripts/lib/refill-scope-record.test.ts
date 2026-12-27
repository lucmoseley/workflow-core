// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildFreshControl } from "./refill-commands.js";
import { writeControlFile } from "./refill-files.js";
import {
	buildScopeChange,
	buildScopeChangeLine,
	buildServedSince,
	buildUntickText,
	readScopeChanges,
} from "./refill-scope-record.mts";

const AT = Date.parse("2026-12-09T08:31:20Z");

const buildMove = (day: number, before: string[] | null, after: string[]) => ({
	at: `2026-12-0${day}T01:00:00.000Z`,
	source: "the panel",
	before,
	after,
});

describe("a scope change (#7430)", () => {
	it("is null where the set is the same, order aside", () => {
		expect(buildScopeChange(["/a", "/b"], ["/b", "/a"], "x", AT)).toBeNull();
	});

	it("names the time, source and both sets, and a first write's before as empty", () => {
		expect(buildScopeChange([], ["/a"], "the panel", AT)).toEqual({
			at: "2026-12-09T08:31:20.000Z",
			source: "the panel",
			before: [],
			after: ["/a"],
		});
		expect(buildScopeChange(null, ["/a"], "x", AT)?.before).toBeNull();
	});

	it("words its log line with what was ticked and unticked", () => {
		const change = buildScopeChange(
			["/a", "/b"],
			["/b", "/c"],
			"the panel",
			AT,
		);
		expect(change && buildScopeChangeLine(change)).toBe(
			"scope change by the panel: ticked /c; unticked /a; repos before [/a, /b], after [/b, /c]",
		);
		const unread = buildScopeChange(null, ["/a"], "x", AT);
		expect(unread && buildScopeChangeLine(unread)).toBe(
			"scope change by x: ticked /a; repos before unread, after [/a]",
		);
	});

	it("names the last untick of a repo's roots, nothing where their last move was a tick, and a missing or unread record", () => {
		const changes = [
			{
				at: "2026-12-08T01:00:00.000Z",
				source: "s1",
				before: [],
				after: ["/a", "/b"],
			},
			{
				at: "2026-12-09T08:31:20.000Z",
				source: "the panel",
				before: ["/a", "/b"],
				after: ["/b"],
			},
			{
				at: "2026-12-09T09:00:00.000Z",
				source: "s2",
				before: ["/b"],
				after: ["/b", "/c"],
			},
		];
		expect(buildUntickText(changes, ["/a"])).toBe(
			"unticked 2026-12-09T08:31Z by the panel",
		);
		expect(buildUntickText(changes, ["/b"])).toBeNull();
		expect(buildUntickText(changes, ["/z"])).toBe("no scope change on record");
		expect(buildUntickText(null, ["/a"])).toMatch(/would not read$/);
	});

	it("dates a root's served stretch from its last tick, and not where it was unticked, never ticked or the record is unread (#8613)", () => {
		const changes = [
			buildMove(1, ["/b"], ["/b", "/a"]),
			buildMove(2, ["/b", "/a"], ["/b"]),
			buildMove(3, ["/b"], ["/b", "/a"]),
			buildMove(4, ["/b", "/a"], ["/b", "/a", "/c"]),
		];
		expect(buildServedSince(changes, "/a")).toBe("2026-12-03T01:00:00.000Z");
		expect(buildServedSince(changes.slice(0, 2), "/a")).toBeNull();
		expect(buildServedSince(changes, "/b")).toBeNull();
		expect(buildServedSince(null, "/a")).toBeNull();
	});

	it("dates a served stretch across a row whose before set was unread (#8613)", () => {
		const tick = buildMove(1, [], ["/a"]);
		const untick = buildMove(2, ["/a"], []);
		const unreadTick = buildMove(3, null, ["/a"]);
		expect(buildServedSince([tick, unreadTick], "/a")).toBe(tick.at);
		expect(buildServedSince([tick, untick, unreadTick], "/a")).toBe(
			unreadTick.at,
		);
		expect(buildServedSince([unreadTick], "/a")).toBeNull();
	});

	it("reads only well-formed rows from the record", () => {
		vi.stubEnv(
			"WFC_REFILL_DIR",
			fs.mkdtempSync(path.join(os.tmpdir(), "refill-scope-rows-")),
		);
		const good = {
			at: "2026-12-09T08:31:20.000Z",
			source: "x",
			before: null,
			after: ["/a"],
		};
		fs.writeFileSync(
			path.join(
				process.env.WFC_REFILL_DIR ?? "",
				".refill-scope-changes.jsonl",
			),
			[good, { ...good, after: [1] }, { ...good, before: "/a" }]
				.map((r) => JSON.stringify(r))
				.join("\n"),
		);
		expect(readScopeChanges()).toEqual([good]);
		fs.rmSync(process.env.WFC_REFILL_DIR ?? "", {
			recursive: true,
			force: true,
		});
		vi.unstubAllEnvs();
	});
});

describe("the control file's write (#7430)", () => {
	let tmp: string;
	beforeEach(() => {
		tmp = fs.mkdtempSync(path.join(os.tmpdir(), "refill-scope-"));
		vi.stubEnv("WFC_REFILL_DIR", tmp);
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		fs.rmSync(tmp, { recursive: true, force: true });
	});

	it("records and logs a write that moves the repos, and nothing for one that leaves them", () => {
		const lines: string[] = [];
		const buildWriter = (source: string) => ({
			source,
			log: (l: string) => lines.push(l),
			now: () => AT,
		});
		const control = buildFreshControl("/a", [], AT);
		writeControlFile(
			{ ...control, scope: { ...control.scope, repos: ["/a"] } },
			buildWriter("first"),
		);
		writeControlFile(
			{
				...control,
				scope: { ...control.scope, repos: ["/a"] },
				stopRequested: true,
			},
			buildWriter("stop"),
		);
		writeControlFile(
			{ ...control, scope: { ...control.scope, repos: [] } },
			buildWriter("the panel"),
		);
		expect(readScopeChanges()).toEqual([
			{
				at: new Date(AT).toISOString(),
				source: "first",
				before: [],
				after: ["/a"],
			},
			{
				at: new Date(AT).toISOString(),
				source: "the panel",
				before: ["/a"],
				after: [],
			},
		]);
		expect(lines).toEqual([
			"scope change by first: ticked /a; repos before [], after [/a]",
			"scope change by the panel: unticked /a; repos before [/a], after []",
		]);
	});
});
