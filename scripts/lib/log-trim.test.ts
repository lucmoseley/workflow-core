// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { trimLog } from "./log-trim.mts";

let dir: string;
let file: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "log-trim-"));
	file = path.join(dir, "loop.log");
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const lines = (n: number) =>
	Array.from({ length: n }, (_, i) => `line ${String(i).padStart(6, "0")}\n`)
		.join("")
		.concat("unfinished tail");

it("cuts an over-cap log in place to its newest whole lines, at most half the cap", () => {
	fs.writeFileSync(file, lines(1000));
	const inode = fs.statSync(file).ino;

	trimLog(file, 4096, 2048);

	const text = fs.readFileSync(file, "utf8");
	expect(Buffer.byteLength(text)).toBeLessThanOrEqual(2048);
	expect(text).toMatch(/^line \d{6}\n/);
	expect(text.endsWith("line 000999\nunfinished tail")).toBe(true);
	expect(fs.statSync(file).ino).toBe(inode);
});

it("leaves a log at or under the cap, and a missing one, as they are", () => {
	fs.writeFileSync(file, lines(10));
	const before = fs.readFileSync(file, "utf8");

	trimLog(file, 4096, 2048);
	trimLog(path.join(dir, "absent.log"), 4096, 2048);

	expect(fs.readFileSync(file, "utf8")).toBe(before);
	expect(fs.existsSync(path.join(dir, "absent.log"))).toBe(false);
});

it("empties an over-cap log whose kept tail holds no line break, never keeping a partial line", () => {
	fs.writeFileSync(file, "x".repeat(5000));

	trimLog(file, 4096, 2048);

	expect(fs.readFileSync(file, "utf8")).toBe("");
});

it("lands an append through a descriptor opened before the trim at the trimmed end, with no NUL gap", () => {
	fs.writeFileSync(file, lines(1000));
	const writer = fs.openSync(file, "a");
	try {
		trimLog(file, 4096, 2048);
		const trimmed = fs.statSync(file).size;
		fs.writeSync(writer, "\nafter the trim\n");

		const bytes = fs.readFileSync(file);
		expect(bytes.length).toBe(trimmed + "\nafter the trim\n".length);
		expect(bytes.includes(0)).toBe(false);
		expect(bytes.toString("utf8").endsWith("tail\nafter the trim\n")).toBe(
			true,
		);
	} finally {
		fs.closeSync(writer);
	}
});
