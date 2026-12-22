// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { FileResult } from "./pass-store.js";
import { lookup, record } from "./pass-store.js";
import {
	A,
	B,
	cachedOf,
	heldAtHead,
	nextAt,
	removeScratchDirsAfterEach,
	repo,
	rewrite,
	run,
	shardOf,
	VALUES,
	write,
} from "./pass-store-repo-testkit.ts";
import { NO_READS, watched } from "./pass-store-testkit.ts";

removeScratchDirsAfterEach();

describe("a run whose per-file verdicts cannot be trusted records no pass", () => {
	it("records no pass of a run that errored outside its files", () => {
		const dir = repo();
		expect(run(dir, [A], { clean: false })).toBe(0);
		expect(cachedOf(dir, [A])).toEqual([]);
	});

	it("records the failures of a run that was not clean, so an older pass no longer caches", () => {
		const dir = repo();
		run(dir, [A, B]);
		expect(run(dir, [A, B], { clean: false, failing: [B] })).toBe(1);
		expect(cachedOf(dir, [A, B])).toEqual([A]);
	});

	it("records nothing of a run nothing watched", () => {
		const dir = repo();
		expect(run(dir, [A], { steadiness: null })).toBe(0);
	});

	it("records no row for a file reaching a module that will not read", () => {
		const dir = repo();
		write(dir, A, 'require("./x.js");\n');
		write(dir, "scripts/x.js", 'require("./deep.js");\n');
		write(dir, "scripts/deep.js", "module.exports = 1;\n");
		const deep = path.join(dir, "scripts/deep.js");
		fs.chmodSync(deep, 0o000);
		try {
			expect(run(dir, [A, B])).toBe(1);
		} finally {
			fs.chmodSync(deep, 0o644);
		}
		expect(cachedOf(dir, [A, B])).toEqual([B]);
	});

	it("records no row for a file reaching a load of no literal", () => {
		const dir = repo();
		write(dir, "lib.js", "module.exports = (file) => require(file);\n");
		expect(run(dir, [A])).toBe(0);
	});

	it("records no row for a file reaching a join off __dirname it cannot tell", () => {
		const dir = repo();
		write(
			dir,
			"lib.js",
			"module.exports = (f) => fs.readFileSync(path.join(__dirname, f));\n",
		);
		expect(run(dir, [A])).toBe(0);
	});

	it("leaves a test file's own such join to the read-edge selector", () => {
		const dir = repo();
		write(
			dir,
			A,
			'const at = path.join(__dirname, "..", "doc.md");\nconst f = (n) => path.join(__dirname, n);\n',
		);
		expect(run(dir, [A])).toBe(1);
	});

	it("records no row for a file whose input was rewritten mid-run", () => {
		const dir = repo();
		expect(run(dir, [A, B], { during: () => rewrite(dir, "doc.md") })).toBe(1);
		expect(cachedOf(dir, [A, B])).toEqual([B]);
	});

	it("neither writes nor reads the store on a rowless run", () => {
		const dir = repo();
		const files: FileResult[] = [{ file: A, outcome: "pass", imports: [] }];
		const base = {
			sha: "x",
			at: nextAt(),
			tree: null,
			root: dir,
			files,
			shared: [],
			clean: true,
			steadiness: watched(dir),
			audits: new Map([[A, { reads: NO_READS }]]),
		};
		expect(record(base, { storeRoot: dir, rowless: true })).toBe(0);
		run(dir, [A]);
		expect(
			lookup([A], { root: dir, storeRoot: dir, values: VALUES, rowless: true })
				.cached,
		).toEqual([]);
	});
});

describe("a red recorded at another layout (#4995)", () => {
	const reformatNewest = (dir: string, file: string, format: number) => {
		const lines = fs
			.readFileSync(shardOf(dir, file), "utf8")
			.trim()
			.split("\n");
		const last = JSON.parse(lines.pop() as string);
		fs.writeFileSync(
			shardOf(dir, file),
			`${[...lines, JSON.stringify({ ...last, format })].join("\n")}\n`,
		);
	};
	const formatOf = (dir: string) =>
		JSON.parse(fs.readFileSync(shardOf(dir, A), "utf8").trim().split("\n")[0])
			.format as number;

	it.each([
		["an older", -1],
		["a newer", 1],
	])(
		"%s layout's newer red on the same content voids an older pass",
		(_which, step) => {
			const dir = repo();
			run(dir, [A]);
			run(dir, [A], { failing: [A] });
			reformatNewest(dir, A, formatOf(dir) + step);
			expect(cachedOf(dir, [A])).toEqual([]);
			expect(heldAtHead(dir)).toBeUndefined();
		},
	);

	it.each([
		["an older", -1],
		["a newer", 1],
	])(
		"%s layout's red leaves the pass standing where an input proves it ran on other content",
		(_which, step) => {
			const dir = repo();
			run(dir, [A]);
			write(dir, "lib.js", "broken\n");
			run(dir, [A], { failing: [A] });
			reformatNewest(dir, A, formatOf(dir) + step);
			write(dir, "lib.js", "lib.js v0\n");
			expect(cachedOf(dir, [A])).toEqual([A]);
		},
	);

	it("takes no path its red found absent as proof of other content", () => {
		const dir = repo();
		run(dir, [A]);
		run(dir, [A], { failing: [A] });
		reformatNewest(dir, A, formatOf(dir) - 1);
		const lines = fs.readFileSync(shardOf(dir, A), "utf8").trim().split("\n");
		const red = JSON.parse(lines.pop() as string);
		red.files[0].inputs["other.md"] = "absent";
		fs.writeFileSync(
			shardOf(dir, A),
			`${[...lines, JSON.stringify(red)].join("\n")}\n`,
		);
		expect(cachedOf(dir, [A])).toEqual([]);
	});

	it("leaves the classifier an older red of this layout behind the pass it voids", () => {
		const dir = repo();
		run(dir, [A], { failing: [A] });
		run(dir, [A]);
		run(dir, [A], { failing: [A] });
		reformatNewest(dir, A, formatOf(dir) - 1);
		expect(heldAtHead(dir)?.red).toBe(true);
	});

	it("leaves a newer pass caching over it", () => {
		const dir = repo();
		run(dir, [A], { failing: [A] });
		reformatNewest(dir, A, formatOf(dir) - 1);
		run(dir, [A]);
		expect(cachedOf(dir, [A])).toEqual([A]);
		expect(heldAtHead(dir)?.red).toBe(false);
	});

	it("voids an older pass where its line names no row this layout can read", () => {
		const dir = repo();
		run(dir, [A]);
		const format = formatOf(dir) + 1;
		fs.appendFileSync(
			shardOf(dir, A),
			`${JSON.stringify({ format, at: nextAt(), results: [{ path: A }] })}\n`,
		);
		expect(cachedOf(dir, [A])).toEqual([]);
		expect(heldAtHead(dir)).toBeUndefined();
	});

	it("is no evidence for the already-red classifier of a red at a commit", () => {
		const dir = repo();
		run(dir, [A], { failing: [A] });
		expect(heldAtHead(dir)?.red).toBe(true);
		reformatNewest(dir, A, formatOf(dir) - 1);
		expect(heldAtHead(dir)).toBeUndefined();
	});

	it("never lets another layout's pass cache over this layout's red", () => {
		const dir = repo();
		run(dir, [A], { failing: [A] });
		run(dir, [A]);
		reformatNewest(dir, A, formatOf(dir) + 1);
		expect(cachedOf(dir, [A])).toEqual([]);
	});
});
