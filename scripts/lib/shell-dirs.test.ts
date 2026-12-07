// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { Dirs, Move } from "./shell-dirs.js";
import {
	dirsAfter,
	isSureStep,
	settleDirs,
	startDirs,
	stepDirs,
} from "./shell-dirs.js";

const there = new Set(["/h", "/a", "/a/b"]);
const isDir = (p: string) => there.has(p);
const buildMove = (
	path: string,
	holds: Move["holds"],
	more: Partial<Move> = {},
) => ({ resolved: { path }, holds, ...more }) as Move;
const standAfter = (cwds: Dirs, ...moves: Move[]) =>
	dirsAfter(cwds, moves, isDir);

describe("a move's directory", () => {
	it.each([
		["/h", { path: "/a" }, "/a"],
		["/h", { path: "b" }, "/h/b"],
		["/h", { empty: true as const }, "/h"],
		["", { path: "b" }, ""],
		["/h", null, ""],
	])("moves %s by %j to %s (#4869)", (at, resolved, want) => {
		expect(dirsAfter([at], [{ resolved, holds: "always" }], isDir)).toEqual([
			want,
		]);
	});
});

describe("stepDirs", () => {
	it("holds an always move outright", () => {
		expect(standAfter(["/h"], buildMove("/nope", "always"))).toEqual(["/nope"]);
	});

	it("holds an if-dir move only where its directory is there", () => {
		expect(standAfter(["/h"], buildMove("/a", "if-dir"))).toEqual(["/a"]);
		expect(standAfter(["/h"], buildMove("/nope", "if-dir"))).toEqual([
			"/nope",
			"/h",
		]);
		expect(standAfter(["/h"], { resolved: null, holds: "if-dir" })).toEqual([
			"",
			"/h",
		]);
	});

	it("leaves a maybe move unmade, but not one that stays put", () => {
		expect(standAfter(["/h"], buildMove("/a", "maybe"))).toEqual(["/a", "/h"]);
		expect(
			standAfter(["/h"], { resolved: { empty: true }, holds: "maybe" }),
		).toEqual(["/h"]);
	});

	it("moves each doubted directory too, each once (#4980)", () => {
		expect(standAfter(["/h", "/a"], buildMove("b", "maybe"))).toEqual([
			"/h/b",
			"/a/b",
			"/h",
			"/a",
		]);
		expect(standAfter(["/h", "/a"], buildMove("/a", "if-dir"))).toEqual(["/a"]);
	});

	it("keeps a chained move's unmade for after its chain (#4009)", () => {
		const chained = stepDirs(
			startDirs(["/h"]),
			buildMove("/nope", "if-dir", { chained: true }),
			isDir,
		);
		expect(chained.dirs).toEqual(["/nope"]);
		expect(chained.pending).toEqual([{ dir: "/h", depth: 0 }]);
		expect(settleDirs(chained)).toMatchObject({
			dirs: ["/nope", "/h"],
			pending: [],
		});
	});

	it("settles a chain's pending into the dirs once, without repeats (#5074)", () => {
		const twice = [
			buildMove("/nope", "if-dir", { chained: true }),
			buildMove("/h", "maybe", { chained: true }),
		].reduce((state, move) => stepDirs(state, move, isDir), startDirs(["/h"]));
		expect(twice).toMatchObject({
			dirs: ["/h"],
			pending: [
				{ dir: "/h", depth: 0 },
				{ dir: "/nope", depth: 0 },
			],
		});
		expect(settleDirs(twice).dirs).toEqual(["/h", "/nope"]);
	});

	it("settles only a chain opened as deep as its end or deeper (#5095)", () => {
		const nested = [
			buildMove("/nope", "if-dir", { chained: true }),
			buildMove("/no2", "if-dir", { chained: true, depth: 1 }),
		].reduce((state, move) => stepDirs(state, move, isDir), startDirs(["/h"]));
		const inner = settleDirs(nested, 1);
		expect(inner).toMatchObject({
			dirs: ["/no2", "/nope"],
			pending: [{ dir: "/h", depth: 0 }],
		});
		expect(settleDirs(inner).dirs).toEqual(["/no2", "/nope", "/h"]);
	});

	it("holds a move after a failed one from all but where that one went (#5010)", () => {
		const failed = stepDirs(
			startDirs(["/h", "/a"]),
			buildMove("b", "if-dir"),
			isDir,
		);
		expect(failed.dirs).toEqual(["/h/b", "/a/b", "/h"]);
		const second = stepDirs(
			failed,
			buildMove("/a", "if-dir", { afterFailed: true }),
			isDir,
		);
		expect(second.dirs).toEqual(["/a", "/h/b", "/a/b"]);
	});

	it("holds no move after a failed one that went somewhere unnamed (#5010)", () => {
		const failed = stepDirs(
			startDirs(["/h"]),
			{ resolved: null, holds: "if-dir" },
			isDir,
		);
		const second = stepDirs(
			failed,
			buildMove("/a", "if-dir", { afterFailed: true }),
			isDir,
		);
		expect(second.dirs).toEqual(["/a", "", "/h"]);
	});
});

describe("isSureStep", () => {
	it.each([
		[["/h"], buildMove("/a", "always"), true],
		[["/h"], buildMove("/a", "if-dir"), true],
		[["/h"], buildMove("/z", "if-dir"), false],
		[["/a"], buildMove("/a", "maybe"), false],
		[["/h", "/a"], buildMove("b", "if-dir"), false],
	] as [Dirs, Move, boolean][])(
		"counts a move sure only where it runs and succeeds from every directory the walk may stand in (#6952): from %j, %j → %s",
		(dirs, move, sure) => {
			expect(isSureStep(startDirs(dirs), move, isDir)).toBe(sure);
		},
	);
});

describe("dirsAfter", () => {
	it("holds a cd sure for its && chain, else as it would alone (#4863)", () => {
		expect(
			standAfter(["/h"], buildMove("/nope", "if-dir", { chained: true })),
		).toEqual(["/nope"]);
		expect(standAfter(["/h"], buildMove("/nope", "if-dir"))).toEqual([
			"/nope",
			"/h",
		]);
		expect(standAfter(["/h"], buildMove("/a", "maybe"))).toEqual(["/a", "/h"]);
	});

	it("settles a chain where a move ends it, out of reach of the moves after (#5082)", () => {
		expect(
			standAfter(
				["/h"],
				buildMove("/nope", "if-dir", { chained: true }),
				buildMove("b", "if-dir", { settles: 0 }),
			),
		).toEqual(["/nope/b", "/nope", "/h"]);
		expect(
			standAfter(
				["/h"],
				buildMove("/nope", "if-dir", { chained: true, settles: 0 }),
				buildMove("b", "if-dir"),
			),
		).toEqual(["/nope/b", "/h/b", "/nope", "/h"]);
	});

	it("settles only the chains a subshell's move opened, at a chain end inside it (#5102)", () => {
		expect(
			standAfter(
				["/h"],
				buildMove("/nope", "if-dir", { chained: true }),
				buildMove("/a", "if-dir", {
					chained: true,
					opensScope: true,
					settles: 0,
				}),
			),
		).toEqual(["/a"]);
	});
});
