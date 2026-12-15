import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	type LogEvent,
	recordSighting,
	type Sighting,
	type Store,
} from "./findings-log.mts";
import { findingsStoreAt } from "./findings-log-store.mts";
import {
	buildPassedVet,
	memoryFindingsStore,
} from "./findings-log-store-fake.ts";
import { keptSpawn } from "./kept-spawn.js";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-15T12:00:00Z");
const PRINT = "scripts/lib/shell-parse.js read-cwd defect";

const buildSighting = (time: string, title = "a sighting"): Sighting => ({
	type: "sighting",
	fingerprint: PRINT,
	subsystem: "shell-parse",
	title,
	body: `${title}.`,
	labels: ["takes:implement"],
	declared: null,
	session: null,
	source: null,
	time,
});

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "findings-store-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const stores: [string, () => Store][] = [
	["the JSONL store", () => findingsStoreAt(path.join(dir, "log.jsonl"))],
	["the in-memory fake", () => memoryFindingsStore().store],
];

describe.each(stores)("%s", (_name, make) => {
	it("reads sightings inside the 28-day window and lifecycle events at any age", () => {
		const store = make();
		const inside = buildSighting(
			new Date(NOW - 28 * DAY + 60_000).toISOString(),
		);
		const outside = buildSighting(
			new Date(NOW - 28 * DAY - 60_000).toISOString(),
		);
		const old: LogEvent = {
			type: "promoted",
			kind: "instance",
			fingerprint: PRINT,
			ticket: 4,
			time: new Date(NOW - 90 * DAY).toISOString(),
		};
		store.transact(NOW, (_events, append, held) => {
			expect(held).toBe(true);
			for (const e of [old, outside, inside]) append(e);
		});
		expect(store.read(NOW)).toEqual([old, inside]);
	});

	it("promotes once across appends made one after another", () => {
		const store = make();
		let n = 500;
		const ports = {
			store,
			repo: "o/r",
			now: () => NOW,
			vet: buildPassedVet,
			gh: (args: string[]) =>
				args[1] === "create" ? `https://github.com/o/r/issues/${n++}\n` : "",
			appendSignature: () => undefined,
		};
		const said = [1, 2, 3, 4].map(
			(i) =>
				recordSighting(
					ports,
					buildSighting(new Date(NOW - i * 1000).toISOString()),
				).said,
		);
		expect(said[2]).toContain("Promoted: #500");
		expect(said[3]).toContain("Posted on #500");
		expect(store.read(NOW).filter((e) => e.type === "promoted")).toHaveLength(
			1,
		);
	});
});

interface Child {
	tag: string;
	out: Promise<string>;
}

describe("the JSONL store under two processes", () => {
	it("makes exactly one promotion when two third sightings race, the create outlasting the other session's whole sighting (#8146)", async () => {
		const file = path.join(dir, "log.jsonl");
		const calls = path.join(dir, "gh-calls");
		const release = path.join(dir, "release-create");
		const seed = [1, 2].map((i) =>
			buildSighting(new Date(Date.now() - i * DAY).toISOString()),
		);
		fs.writeFileSync(file, seed.map((e) => `${JSON.stringify(e)}\n`).join(""));
		const child = path.join(dir, "append.mjs");
		fs.writeFileSync(
			child,
			`import fs from "node:fs";
const { recordSighting } = await import(${JSON.stringify(path.join(import.meta.dirname, "findings-log.mts"))});
const { findingsStoreAt } = await import(${JSON.stringify(path.join(import.meta.dirname, "findings-log-store.mts"))});
const [file, calls, release, start, tag] = process.argv.slice(2);
while (Date.now() < Number(start));
const gh = (args) => {
	fs.appendFileSync(calls, args[1] + "\\n");
	if (args[1] !== "create") return "";
	// guess, #8146
	const until = Date.now() + 15_000;
	// guess, #8146
	while (!fs.existsSync(release) && Date.now() < until)
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
	return "https://github.com/o/r/issues/700\\n";
};
const s = ${JSON.stringify(seed[0])};
process.stdout.write(recordSighting(
	{ store: findingsStoreAt(file), gh, repo: "o/r", now: Date.now, appendSignature: () => {}, vet: (d) => ({ refusal: null, body: d.body }) },
	{ ...s, title: tag, time: new Date().toISOString() },
).said);
`,
		);
		// guess, #8129
		const start = String(Date.now() + 1500);
		const children: Child[] = ["first", "second"].map((tag) => ({
			tag,
			out: new Promise<string>((resolve, reject) => {
				const p = keptSpawn("concurrent").spawn(
					process.execPath,
					[child, file, calls, release, start, tag],
					{ stdio: ["ignore", "pipe", "pipe"] },
				);
				let out = "";
				let err = "";
				p.stdout?.on("data", (d) => {
					out += d;
				});
				p.stderr?.on("data", (d) => {
					err += d;
				});
				p.on("close", (code) =>
					code === 0 ? resolve(out) : reject(new Error(err)),
				);
			}),
		}));
		const waiter = await Promise.race(children.map((c) => c.out.then(() => c)));
		const waited = await waiter.out;
		expect(waited).toContain("Another session is promoting");
		expect(fs.readFileSync(calls, "utf8").trim().split("\n")).toEqual([
			"create",
		]);
		fs.writeFileSync(release, "");
		const promoter = await children.find((c) => c !== waiter)?.out;
		expect(promoter).toContain("Promoted: #700");
		const events: LogEvent[] = fs
			.readFileSync(file, "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l));
		expect(events.filter((e) => e.type === "promoted")).toHaveLength(1);
		expect(events.filter((e) => e.type === "sighting")).toHaveLength(4);
		expect(fs.readFileSync(calls, "utf8").trim().split("\n")).toEqual([
			"create",
		]);
		// guess, #8146
	}, 20_000);
});

describe("the JSONL store, reading a row", () => {
	it("skips a sighting row missing its fingerprint or with an unreadable time", () => {
		const file = path.join(dir, "log.jsonl");
		const good = buildSighting(new Date(NOW - DAY).toISOString());
		const { fingerprint: _dropped, ...partial } = good;
		fs.writeFileSync(
			file,
			[good, partial, { ...good, time: "undefined" }]
				.map((e) => JSON.stringify(e))
				.join("\n"),
		);
		expect(findingsStoreAt(file).read(NOW)).toEqual([good]);
	});
});
