// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	dataOrThrow,
	readBytes,
	readJson,
	readTail,
	readText,
} from "./file-read.js";

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "file-read-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("readText", () => {
	it("reads a present file's text", () => {
		const file = path.join(dir, "a");
		fs.writeFileSync(file, "héllo");
		expect(readText(file)).toEqual({ state: "read", data: "héllo" });
	});

	it("reads an empty file as read, not absent", () => {
		const file = path.join(dir, "a");
		fs.writeFileSync(file, "");
		expect(readText(file)).toEqual({ state: "read", data: "" });
	});

	it("reads a missing file, and a dangling symlink, as absent", () => {
		const link = path.join(dir, "link");
		fs.symlinkSync(path.join(dir, "gone"), link);
		expect(readText(path.join(dir, "nope"))).toEqual({ state: "absent" });
		expect(readText(link)).toEqual({ state: "absent" });
	});

	it("reads a path under a file, as existsSync does, as absent", () => {
		const file = path.join(dir, "a");
		fs.writeFileSync(file, "");
		expect(readText(path.join(file, "b"))).toEqual({ state: "absent" });
	});

	it("reads any other fault as unreadable, carrying the error", () => {
		const got = readText(dir);
		expect(got.state).toBe("unreadable");
		if (got.state !== "unreadable") return;
		expect((got.error as NodeJS.ErrnoException).code).toBe("EISDIR");
		expect(got.message).toMatch(/EISDIR/);
	});
});

describe("readBytes", () => {
	it("reads the raw bytes, undecoded", () => {
		const file = path.join(dir, "a");
		const bytes = Buffer.from([0xff, 0xfe, 0x00]);
		fs.writeFileSync(file, bytes);
		const got = readBytes(file);
		expect(got.state).toBe("read");
		if (got.state === "read") expect(got.data.equals(bytes)).toBe(true);
	});

	it("reads a missing file as absent", () => {
		expect(readBytes(path.join(dir, "nope"))).toEqual({ state: "absent" });
	});
});

describe("readJson", () => {
	it("parses a present file", () => {
		const file = path.join(dir, "a.json");
		fs.writeFileSync(file, '{"n": 1}');
		expect(readJson(file)).toEqual({ state: "read", data: { n: 1 } });
	});

	it("reads a missing file as absent", () => {
		expect(readJson(path.join(dir, "nope"))).toEqual({ state: "absent" });
	});

	it("reads a directory as unreadable", () => {
		expect(readJson(dir).state).toBe("unreadable");
	});

	it("reads malformed JSON as unreadable, naming the parse error", () => {
		const file = path.join(dir, "a.json");
		fs.writeFileSync(file, "{not json");
		const got = readJson(file);
		expect(got.state).toBe("unreadable");
		if (got.state !== "unreadable") return;
		expect(got.error).toBeInstanceOf(SyntaxError);
		expect(got.message).toMatch(/JSON/);
	});
});

describe("readTail", () => {
	it("reads the last bytes, partial where they start mid-file", () => {
		const file = path.join(dir, "a");
		fs.writeFileSync(file, "one\ntwo\nthree\n");
		expect(readTail(file, 6)).toEqual({
			state: "read",
			data: { text: "three\n", partial: true },
		});
	});

	it("reads a file shorter than the tail whole, not partial", () => {
		const file = path.join(dir, "a");
		fs.writeFileSync(file, "one\n");
		expect(readTail(file, 64)).toEqual({
			state: "read",
			data: { text: "one\n", partial: false },
		});
	});

	it("tells a missing file apart from an unreadable one", () => {
		expect(readTail(path.join(dir, "nope"), 8)).toEqual({ state: "absent" });
		expect(readTail(dir, 8).state).toBe("unreadable");
	});
});

describe("dataOrThrow", () => {
	it("gives a read's data, null for an absent file, and throws an unreadable one's error", () => {
		fs.writeFileSync(path.join(dir, "a"), "x");
		expect(dataOrThrow(readText(path.join(dir, "a")))).toBe("x");
		expect(dataOrThrow(readText(path.join(dir, "nope")))).toBeNull();
		expect(() => dataOrThrow(readText(dir))).toThrow();
	});
});
