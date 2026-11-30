// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { writeJobName } from "./job-name.js";
import { jobDirPath, jobStatePath, readJobRecord } from "./job-paths.js";

let seat: string;

beforeEach(() => {
	seat = fs.mkdtempSync(path.join(os.tmpdir(), "job-name-"));
});

afterEach(() => {
	fs.rmSync(seat, { recursive: true, force: true });
});

function seedAutoNamedRecord() {
	fs.mkdirSync(jobDirPath(seat, "c0de7a11"), { recursive: true });
	fs.writeFileSync(
		jobStatePath(seat, "c0de7a11"),
		JSON.stringify({
			state: "working",
			name: "an auto title",
			nameSource: "auto",
		}),
	);
}

it("writes the name, sourced as the user's, keeping the record's other fields", () => {
	seedAutoNamedRecord();
	expect(writeJobName(seat, "c0de7a11", "Implement 7: a title")).toBeNull();
	expect(readJobRecord(seat, "c0de7a11")).toEqual({
		state: "working",
		name: "Implement 7: a title",
		nameSource: "user",
	});
});

it("names a job with no record as unwritten, creating none", () => {
	expect(writeJobName(seat, "c0de7a11", "n")).toMatch(/ENOENT/);
	expect(fs.existsSync(jobDirPath(seat, "c0de7a11"))).toBe(false);
});

it("names a record that holds no object as unwritten, leaving it", () => {
	fs.mkdirSync(jobDirPath(seat, "c0de7a11"), { recursive: true });
	fs.writeFileSync(jobStatePath(seat, "c0de7a11"), "null");
	expect(writeJobName(seat, "c0de7a11", "n")).toMatch(/holds no job record/);
	expect(fs.readFileSync(jobStatePath(seat, "c0de7a11"), "utf8")).toBe("null");
});

it("loses the name to a harness write that read the record before it, a harness limit (#5609)", () => {
	seedAutoNamedRecord();
	const staleRead = readJobRecord(seat, "c0de7a11");
	if (typeof staleRead !== "object" || staleRead === null)
		throw new Error("no record");
	expect(writeJobName(seat, "c0de7a11", "Implement 7: a title")).toBeNull();
	expect(readJobRecord(seat, "c0de7a11")).toMatchObject({
		name: "Implement 7: a title",
		nameSource: "user",
	});
	fs.writeFileSync(
		jobStatePath(seat, "c0de7a11"),
		JSON.stringify({ ...staleRead, state: "idle" }),
	);
	expect(readJobRecord(seat, "c0de7a11")).toEqual({
		state: "idle",
		name: "an auto title",
		nameSource: "auto",
	});
});
