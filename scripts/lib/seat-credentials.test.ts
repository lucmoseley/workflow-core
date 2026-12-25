// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	readBlankedAt,
	readBlankedText,
	readLoginWrittenAt,
} from "./seat-credentials.mts";
import { writeCredentials } from "./seat-credentials-testkit.ts";

let seat = "";
beforeEach(() => {
	seat = fs.mkdtempSync(path.join(os.tmpdir(), "seat-credentials-"));
});
afterEach(() => {
	fs.rmSync(seat, { recursive: true, force: true });
});

const T = Date.parse("2026-12-16T07:26:31Z");

describe("a seat's login (#8551)", () => {
	it("is dated by its file's mtime, and by nothing where the file holds none", () => {
		expect(readLoginWrittenAt(seat)).toBeNull();
		writeCredentials(seat, "signed-in", T);
		expect(readLoginWrittenAt(seat)).toBe(T);
		for (const shape of ["blanked", "logged-out"] as const) {
			writeCredentials(seat, shape, T);
			expect(readLoginWrittenAt(seat)).toBeNull();
		}
	});
});

describe("a seat's blanked login (#8187)", () => {
	it("dates a blanked file by its mtime", () => {
		writeCredentials(seat, "blanked", T);
		expect(readBlankedAt(seat)).toBe(T);
		expect(readBlankedText(seat)).toBe(
			"its tokens were blanked at 2026-12-16T07:26:31.000Z, the shape a rejected token refresh leaves",
		);
	});

	it.each(["signed-in", "logged-out"] as const)(
		"reads a %s file as not blanked",
		(shape) => {
			writeCredentials(seat, shape, T);
			expect(readBlankedAt(seat)).toBeNull();
		},
	);

	it("reads a missing file as not blanked", () => {
		expect(readBlankedAt(seat)).toBeNull();
		expect(readBlankedAt(path.join(seat, "absent"))).toBeNull();
	});

	it("reads malformed JSON as not blanked", () => {
		fs.writeFileSync(path.join(seat, ".credentials.json"), "{not json");
		expect(readBlankedAt(seat)).toBeNull();
	});
});
