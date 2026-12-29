import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { mkScratchDir } from "./git-fixture.ts";
import { MinuteTail } from "./minute-tail.js";

describe("MinuteTail", () => {
	const made: string[] = [];
	afterEach(() => {
		for (const dir of made.splice(0))
			fs.rmSync(dir, { recursive: true, force: true });
	});
	const buildDir = () => {
		const dir = mkScratchDir("minute-tail-");
		made.push(dir);
		return dir;
	};

	it("counts each ended row once, and starts over on a file cut short", () => {
		const file = path.join(buildDir(), "minutes.jsonl");
		fs.writeFileSync(file, '{"n":1}\n{"n":2}\n{"n":');
		const tail = new MinuteTail(file, () => true);
		expect([tail.advance(), tail.count]).toEqual([true, 2]);
		expect([tail.advance(), tail.count]).toEqual([false, 2]);
		fs.appendFileSync(file, "3}\n");
		expect([tail.advance(), tail.count, tail.last]).toEqual([
			true,
			3,
			{ n: 3 },
		]);
		fs.writeFileSync(file, '{"n":4}\n');
		expect([tail.advance(), tail.count]).toEqual([true, 1]);
	});

	it("reads nothing new where the file is absent", () => {
		const tail = new MinuteTail(
			path.join(buildDir(), "none.jsonl"),
			() => true,
		);
		expect(tail.advance()).toBe(false);
	});

	it("throws on a file that opens and will not read", () => {
		const tail = new MinuteTail(buildDir(), () => true);
		expect(() => tail.advance()).toThrow("EISDIR");
	});
});
