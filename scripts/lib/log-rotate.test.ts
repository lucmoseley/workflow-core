// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { rotateLog, rotateOversized } from "./log-rotate.js";

const LOG = "/nowhere/errors.log";

function fakeFs(opts: {
	size?: number;
	statThrows?: NodeJS.ErrnoException;
	renameThrows?: NodeJS.ErrnoException;
}) {
	const renames: string[][] = [];
	return {
		renames,
		statSync(_p: string) {
			if (opts.statThrows) throw opts.statThrows;
			return { size: opts.size ?? 0 };
		},
		renameSync(from: string, to: string) {
			if (opts.renameThrows) throw opts.renameThrows;
			renames.push([from, to]);
		},
	};
}

const errno = (code: string) => Object.assign(new Error(code), { code });

describe("the size test", () => {
	it("leaves a log at or under the limit alone", () => {
		for (const readSize of [0, 99, 100]) {
			const io = fakeFs({ size: readSize });
			expect(
				rotateLog(LOG, readSize, { fs: io, limit: 100, cost: "" }),
			).toBeNull();
			expect(io.renames).toEqual([]);
		}
	});

	it("moves an oversized log aside, keeping one generation", () => {
		const io = fakeFs({ size: 101 });
		expect(rotateLog(LOG, 101, { fs: io, limit: 100, cost: "" })).toBeNull();
		expect(io.renames).toEqual([[LOG, `${LOG}.1`]]);
	});
});

describe("concurrent rotation", () => {
	it("does NOT rotate a log that grew between the read and the stat", () => {
		const io = fakeFs({ size: 300 });
		expect(rotateLog(LOG, 200, { fs: io, limit: 100, cost: "" })).toBeNull();
		expect(io.renames).toEqual([]);
	});

	it("says nothing when another session rotated it first", () => {
		const io = fakeFs({ size: 200, renameThrows: errno("ENOENT") });
		expect(rotateLog(LOG, 200, { fs: io, limit: 100, cost: "" })).toBeNull();
	});

	it("says nothing when the log vanished before the stat", () => {
		const io = fakeFs({ statThrows: errno("ENOENT") });
		expect(rotateLog(LOG, 200, { fs: io, limit: 100, cost: "" })).toBeNull();
	});
});

describe("a rotation that genuinely failed", () => {
	it("reports the size and the errno", () => {
		const io = fakeFs({ size: 200, renameThrows: errno("EACCES") });
		const msg = rotateLog(LOG, 200, { fs: io, limit: 100, cost: "" });
		expect(msg).toContain(LOG);
		expect(msg).toContain("200 bytes");
		expect(msg).toContain("EACCES");
	});

	it("falls back to the message where there is no errno", () => {
		const io = fakeFs({ size: 200, renameThrows: new Error("disk on fire") });
		expect(rotateLog(LOG, 200, { fs: io, limit: 100, cost: "" })).toContain(
			"disk on fire",
		);
	});
});

describe("the limit", () => {
	const EightMb = 8 * 1024 * 1024;
	const rotates = (readSize: number) => {
		const io = fakeFs({ size: readSize });
		expect(rotateLog(LOG, readSize, { fs: io, cost: "" })).toBeNull();
		return io.renames.length > 0;
	};

	it("is 8 MB", () => {
		vi.stubEnv("WFC_ROTATE_AT", "");
		expect(rotates(EightMb)).toBe(false);
		expect(rotates(EightMb + 1)).toBe(true);
	});

	it("takes WFC_ROTATE_AT", () => {
		vi.stubEnv("WFC_ROTATE_AT", "2000");
		expect(rotates(2000)).toBe(false);
		expect(rotates(2001)).toBe(true);
	});

	it("ignores an override that is not a usable size", () => {
		for (const override of ["0", "-1", "lots", ""]) {
			vi.stubEnv("WFC_ROTATE_AT", override);
			expect(rotates(EightMb)).toBe(false);
			expect(rotates(EightMb + 1)).toBe(true);
		}
	});
});

describe("against a real filesystem", () => {
	it("replaces the generation already at .1, and the live path is gone", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "log-rotate-"));
		try {
			const log = path.join(dir, "errors.log");
			fs.writeFileSync(log, "x".repeat(200));
			fs.writeFileSync(`${log}.1`, "an older generation\n");

			expect(rotateLog(log, 200, { limit: 100, cost: "" })).toBeNull();

			expect(fs.existsSync(log)).toBe(false);
			expect(fs.readFileSync(`${log}.1`, "utf8")).toBe("x".repeat(200));
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("what an unrotated log costs (#6404)", () => {
	it("names the cost its caller gives, and none where it gives none", () => {
		const io = () => fakeFs({ size: 200, renameThrows: errno("EACCES") });
		expect(
			rotateLog(LOG, 200, { fs: io(), limit: 100, cost: "it is read whole" }),
		).toMatch(/ — it is read whole, and nothing is bounding its growth$/);
		expect(rotateLog(LOG, 200, { fs: io(), limit: 100, cost: "" })).toMatch(
			/\), so nothing is bounding its growth$/,
		);
	});
});

describe("rotateOversized (#6404)", () => {
	it("sizes the log itself, rotating one past the limit and leaving an absent one", () => {
		const io = fakeFs({ size: 101 });
		expect(rotateOversized(LOG, { fs: io, limit: 100 })).toBeNull();
		expect(io.renames).toEqual([[LOG, `${LOG}.1`]]);
		expect(
			rotateOversized(LOG, { fs: fakeFs({ statThrows: errno("ENOENT") }) }),
		).toBeNull();
	});

	it("reports a log it cannot size, never reading it as empty", () => {
		const msg = rotateOversized(LOG, {
			fs: fakeFs({ statThrows: errno("EACCES") }),
			limit: 100,
		});
		expect(msg).toContain(LOG);
		expect(msg).toContain("EACCES");
	});
});
