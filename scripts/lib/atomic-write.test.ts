// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	asidePid,
	createFileExclusive,
	sweepDeadAsides,
	writeFileAtomic,
} from "./atomic-write.js";

let dir: string;
let file: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "atomic-write-"));
	file = path.join(dir, "record.json");
	fs.writeFileSync(file, "old\n");
});

afterEach(() => {
	vi.restoreAllMocks();
	fs.rmSync(dir, { recursive: true, force: true });
});

describe("writeFileAtomic", () => {
	it("keeps the old bytes at the target until the new ones are whole", () => {
		let seen: string | undefined;
		writeFileAtomic(file, "new\n", {
			beforeRename: () => {
				seen = fs.readFileSync(file, "utf8");
			},
		});
		expect(seen).toBe("old\n");
		expect(fs.readFileSync(file, "utf8")).toBe("new\n");
		expect(fs.readdirSync(dir)).toEqual(["record.json"]);
	});

	it("names its aside so no reader listing the target's name prefix meets it", () => {
		let names: string[] = [];
		writeFileAtomic(file, "new\n", {
			beforeRename: () => {
				names = fs.readdirSync(dir);
			},
		});
		expect(names.filter((n) => n.startsWith("record"))).toEqual([
			"record.json",
		]);
	});

	it("keeps the old file's mode where no mode is given", () => {
		fs.chmodSync(file, 0o640);
		writeFileAtomic(file, "new\n");
		expect(fs.statSync(file).mode & 0o777).toBe(0o640);
	});

	it("writes and renames through the fs it is handed", () => {
		const renamed: string[] = [];
		writeFileAtomic(path.join(dir, "made", "record.json"), "new\n", {
			mkdir: true,
			fs: {
				...fs,
				renameSync: (from: fs.PathLike, to: fs.PathLike) => {
					renamed.push(path.basename(String(to)));
					fs.renameSync(from, to);
				},
			},
		});
		expect(renamed).toEqual(["record.json"]);
		expect(fs.readFileSync(path.join(dir, "made", "record.json"), "utf8")).toBe(
			"new\n",
		);
	});

	it("leaves the old file and no aside when the write tears", () => {
		const real = fs.writeFileSync;
		vi.spyOn(fs, "writeFileSync").mockImplementation((target) => {
			real(target, "ne");
			throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
		});
		expect(() => writeFileAtomic(file, "new\n")).toThrow("ENOSPC");
		vi.restoreAllMocks();
		expect(fs.readFileSync(file, "utf8")).toBe("old\n");
		expect(fs.readdirSync(dir)).toEqual(["record.json"]);
	});

	it("leaves the old file and no aside when beforeRename throws", () => {
		expect(() =>
			writeFileAtomic(file, "new\n", {
				beforeRename: () => {
					throw new Error("log refused");
				},
			}),
		).toThrow("log refused");
		expect(fs.readFileSync(file, "utf8")).toBe("old\n");
		expect(fs.readdirSync(dir)).toEqual(["record.json"]);
	});

	it("creates the directory under mkdir and sets mode past the umask", () => {
		const nested = path.join(dir, "a", "b", "secret");
		const umask = process.umask(0o077);
		try {
			writeFileAtomic(nested, "s", { mkdir: true, mode: 0o640 });
		} finally {
			process.umask(umask);
		}
		expect(fs.readFileSync(nested, "utf8")).toBe("s");
		expect(fs.statSync(nested).mode & 0o777).toBe(0o640);
	});
});

describe("createFileExclusive", () => {
	it("creates the file whole and leaves no aside", () => {
		const fresh = path.join(dir, "fresh.json");
		createFileExclusive(fresh, "whole\n");
		expect(fs.readFileSync(fresh, "utf8")).toBe("whole\n");
		expect(fs.readdirSync(dir).sort()).toEqual(["fresh.json", "record.json"]);
	});

	it("throws EEXIST over an existing file, leaving it and no aside", () => {
		expect(() => createFileExclusive(file, "new\n")).toThrow(
			expect.objectContaining({ code: "EEXIST" }),
		);
		expect(fs.readFileSync(file, "utf8")).toBe("old\n");
		expect(fs.readdirSync(dir)).toEqual(["record.json"]);
	});
});

describe("sweepDeadAsides", () => {
	it("removes a dead writer's aside file, keeping a live writer's, a directory, an undotted name and the target (#7572)", () => {
		const dead = path.join(dir, ".record.json.99999999.0a1b2c3d.tmp");
		const live = path.join(dir, `.record.json.${process.pid}.0a1b2c3d.tmp`);
		const deadDir = path.join(dir, ".record.json.99999998.0a1b2c3d.tmp");
		const undotted = path.join(dir, "record.json.99999999.0a1b2c3d.tmp");
		fs.writeFileSync(dead, "x");
		fs.writeFileSync(live, "x");
		fs.writeFileSync(undotted, "x");
		fs.mkdirSync(deadDir);
		expect(sweepDeadAsides(dir, (pid) => pid === process.pid)).toEqual({
			kind: "swept",
			stuck: [],
		});
		expect(fs.readdirSync(dir).sort()).toEqual(
			[
				path.basename(deadDir),
				path.basename(live),
				path.basename(undotted),
				"record.json",
			].sort(),
		);
	});
});

describe("sweepDeadAsides' unremovable asides", () => {
	it.skipIf(process.getuid?.() === 0)(
		"returns a dead aside it cannot remove",
		() => {
			const dead = path.join(dir, ".record.json.99999999.0a1b2c3d.tmp");
			fs.writeFileSync(dead, "x");
			fs.chmodSync(dir, 0o555);
			try {
				expect(sweepDeadAsides(dir, () => false)).toEqual({
					kind: "swept",
					stuck: [dead],
				});
			} finally {
				fs.chmodSync(dir, 0o755);
			}
		},
	);

	it.skipIf(process.getuid?.() === 0)(
		"names a directory it cannot read",
		() => {
			fs.chmodSync(dir, 0o333);
			try {
				expect(sweepDeadAsides(dir, () => false)).toEqual({
					kind: "unreadable",
					dir,
				});
			} finally {
				fs.chmodSync(dir, 0o755);
			}
		},
	);

	it("reads a missing directory as swept, with nothing stuck", () => {
		expect(sweepDeadAsides(path.join(dir, "absent"), () => false)).toEqual({
			kind: "swept",
			stuck: [],
		});
	});
});

describe("asidePid", () => {
	it("reads the writer's pid off the aside writeFileAtomic really makes", () => {
		let names: string[] = [];
		writeFileAtomic(file, "new\n", {
			beforeRename: () => {
				names = fs.readdirSync(dir).filter((n) => n !== "record.json");
			},
		});
		expect(names).toHaveLength(1);
		expect(asidePid("record.json", names[0])).toBe(process.pid);
	});

	it.each([
		"record.json",
		"record.json.12.0a1b2c3d.tmp",
		".record.json.12.0a1b2c3.tmp",
		".record.json.12.0A1B2C3D.tmp",
		".recordXjson.12.0a1b2c3d.tmp",
		".other.json.12.0a1b2c3d.tmp",
	])("reads %s as no aside of record.json", (name) => {
		expect(asidePid("record.json", name)).toBeNull();
	});
});
