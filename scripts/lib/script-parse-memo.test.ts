// @vitest-environment node

import { describe, expect, it } from "vitest";

const {
	memoCommandParse,
	memoScriptParse,
	withScriptParseMemo,
}: typeof import("./script-parse-memo.mts") = require("./script-parse-memo.mts");
const {
	parseCommand,
	TEXT_ONLY_PORTS,
	unmask,
	walkCommands,
}: typeof import("./shell-parse.js") = require("./shell-parse.js");

const noDirs = () => false;

function counted() {
	let calls = 0;
	const compute = () => {
		calls += 1;
		return calls;
	};
	return { compute, calls: () => calls };
}

interface Run {
	words: string[];
	dirs: unknown;
	chdirs: unknown;
}

const CD_AND_ARRAY_COMMAND = `bash -c 'cd /t && a=(x "y z") && ls "p q"'`;
const LASTPIPE_SCRIPT = "echo | alias cd=false; cd /usr; gh x";
const ALLEXPORT_SCRIPT = `$'D=/c; bash -c \\'cd /b; cd "$D"\\ngh x\\''`;
const WALK_PORTS = { ...TEXT_ONLY_PORTS, cwd: "/r" };

function walkParsedCommand(
	command: string,
	visit: Parameters<typeof walkCommands>[1],
): void {
	walkCommands(parseCommand(command, {}), visit, WALK_PORTS);
}

function walkRuns(command: string): Run[] {
	const runs: Run[] = [];
	walkParsedCommand(command, (cmd) => {
		for (const run of cmd.runs())
			runs.push({
				words: run.words.map((w) => unmask(w, cmd.spans)),
				dirs: run.dirs(),
				chdirs: run.chdirs,
			});
	});
	return JSON.parse(
		JSON.stringify(runs, (_key, value) =>
			value instanceof Map ? [...value] : value,
		),
	);
}

function expectSharedParsesMatchAlone(command: string, cores: number): Run[] {
	const alone = walkRuns(command);
	const shared = withScriptParseMemo(() =>
		Array.from({ length: cores }, () => walkRuns(command)),
	);
	for (const runs of shared) expect(runs).toEqual(alone);
	return alone;
}

function ghDirs(runs: Run[]): unknown[] {
	return runs.filter((run) => run.words[0] === "gh").map((run) => run.dirs);
}

describe("memoScriptParse", () => {
	it("computes equal inputs once inside the scope, and every time outside it returning the built value as is", () => {
		const inside = counted();
		withScriptParseMemo(() => {
			memoScriptParse(["s", ["a"], null], inside.compute, noDirs);
			withScriptParseMemo(() =>
				memoScriptParse(["s", ["a"], null], inside.compute, noDirs),
			);
			memoScriptParse(["s", ["b"], null], inside.compute, noDirs);
		});
		expect(inside.calls()).toBe(2);
		const outside = counted();
		memoScriptParse(["s", ["a"], null], outside.compute, noDirs);
		memoScriptParse(["s", ["a"], null], outside.compute, noDirs);
		expect(outside.calls()).toBe(2);
		const built = {};
		expect(memoScriptParse(["s"], () => built, noDirs)).toBe(built);
	});

	it("hands each call inside the scope its own copy of the kept value", () => {
		const [first, second] = withScriptParseMemo(() => {
			const buildValue = () => ({ list: [{ map: new Map([["k", "v"]]) }] });
			const a = memoScriptParse(["s"], buildValue, noDirs);
			a.list[0].map.set("k", "edited");
			a.list.push({ map: new Map() });
			return [a, memoScriptParse(["s"], buildValue, noDirs)];
		});
		expect(second).toEqual({ list: [{ map: new Map([["k", "v"]]) }] });
		expect(second.list[0]).not.toBe(first.list[0]);
	});

	it("reuses a kept value only where isDir answers every question its compute asked as it did then (#7755)", () => {
		let calls = 0;
		const compute = (isDir: (p: string) => boolean) => {
			calls += 1;
			return isDir("/a");
		};
		const got = withScriptParseMemo(() => [
			memoScriptParse(["s"], compute, () => true),
			memoScriptParse(["s"], compute, (p) => p === "/a"),
			memoScriptParse(["s"], compute, () => false),
			memoScriptParse(["s"], compute, (p) => p !== "/a"),
		]);
		expect(got).toEqual([true, true, false, false]);
		expect(calls).toBe(2);
	});

	it("starts each scope empty", () => {
		const twice = counted();
		withScriptParseMemo(() => memoScriptParse(["s"], twice.compute, noDirs));
		withScriptParseMemo(() => memoScriptParse(["s"], twice.compute, noDirs));
		expect(twice.calls()).toBe(2);
	});
});

describe("memoCommandParse", () => {
	it("computes once per command and same reading inside the scope, and every time outside it", () => {
		const inside = counted();
		const isAny = () => true;
		const got = withScriptParseMemo(() => [
			memoCommandParse("a", isAny, inside.compute),
			withScriptParseMemo(() => memoCommandParse("a", isAny, inside.compute)),
			memoCommandParse("b", isAny, inside.compute),
			memoCommandParse("a", (n) => n !== 1, inside.compute),
			memoCommandParse("a", (n) => n === 3, inside.compute),
		]);
		expect(got).toEqual([1, 1, 2, 3, 3]);
		const outside = counted();
		memoCommandParse("a", isAny, outside.compute);
		memoCommandParse("a", isAny, outside.compute);
		expect(outside.calls()).toBe(2);
	});
});

describe("a shared command parse", () => {
	const command = `git commit -m "a b" && cat <<'E' > "$D/f"\nx\nE`;

	it("gives each caller its own spans to add to, over one parse", () => {
		const [first, second] = withScriptParseMemo(() => {
			const edited = parseCommand(command, {});
			edited.spans.push("'added");
			return [edited, parseCommand(command, {})];
		});
		expect(second.segments).toBe(first.segments);
		expect(second).toEqual(parseCommand(command, {}));
	});

	it("parses again for other variables or another inherited reading", () => {
		const reads = withScriptParseMemo(() => [
			parseCommand(command, { D: "/a" }),
			parseCommand(command, { D: "/b" }),
			parseCommand(command, { D: "/a", E: "" }),
			parseCommand(command, { D: "/a" }, undefined, false),
		]);
		expect(new Set(reads.map((read) => read.segments)).size).toBe(4);
		expect(reads.map((read) => read.vars)).toEqual([
			{ D: "/a" },
			{ D: "/b" },
			{ D: "/a", E: "" },
			{ D: "/a" },
		]);
	});

	it("keeps one core's edits to a command's words out of the next core's", () => {
		const alone = walkRuns(command);
		const next = withScriptParseMemo(() => {
			walkParsedCommand(command, (cmd) => {
				cmd.words.push("edited");
				cmd.leading.push("edited");
				cmd.typed.length = 0;
			});
			return walkRuns(command);
		});
		expect(next).toEqual(alone);
	});
});

describe("a shared script parse", () => {
	it("gives every core of a dispatch the runs a lone parse gives (#6718)", () => {
		const command = `bash -c "echo 'a b'; ls \\"x y\\" && sh -c 'rm \\"q r\\"'"`;
		const alone = expectSharedParsesMatchAlone(command, 3);
		expect(alone.map((run) => run.words[0])).toEqual(["echo", "ls", "rm"]);
	});

	it("gives every core the chdirs and held array spans a lone parse gives (#6718)", () => {
		const alone = expectSharedParsesMatchAlone(CD_AND_ARRAY_COMMAND, 2);
		expect(alone.map((run) => run.words[0])).toEqual(["cd", "x", "ls"]);
	});

	it("keeps one core's edits to its runs out of the next core's (#6718; the memo is hit: 'gives each core the dirs its own isDir gives')", () => {
		const alone = walkRuns(CD_AND_ARRAY_COMMAND);
		const next = withScriptParseMemo(() => {
			walkParsedCommand(CD_AND_ARRAY_COMMAND, (cmd) => {
				for (const run of cmd.runs()) {
					run.words.push("edited");
					for (const cd of run.chdirs) {
						cd.dir = "/edited";
						cd.vars?.set("edited", "edited");
					}
				}
			});
			return walkRuns(CD_AND_ARRAY_COMMAND);
		});
		expect(next).toEqual(alone);
	});

	it("gives every core a lone parse's lastpipe dirs from an exported BASHOPTS (#6718)", () => {
		const define = `f() { bash -c '${LASTPIPE_SCRIPT}'; }`;
		const alone = expectSharedParsesMatchAlone(
			`bash -c "${define}; export BASHOPTS=lastpipe; f"`,
			2,
		);
		const unexported = walkRuns(`bash -c "${define}; f"`);
		expect(ghDirs(alone)).toHaveLength(1);
		expect(ghDirs(alone)).not.toEqual(ghDirs(unexported));
	});

	it("keys a script parse on whether its shell was launched with lastpipe (#6718)", () => {
		const command = `bash -c '${LASTPIPE_SCRIPT}'; bash -O lastpipe -c '${LASTPIPE_SCRIPT}'`;
		const alone = expectSharedParsesMatchAlone(command, 1);
		expect(ghDirs(alone)).toHaveLength(2);
		const [plain, lastpipe] = ghDirs(alone);
		expect(plain).not.toEqual(lastpipe);
	});

	it("keys a script parse on whether its shell was launched with allexport (#6978)", () => {
		const command = `bash -c ${ALLEXPORT_SCRIPT}; bash -a -c ${ALLEXPORT_SCRIPT}`;
		const [plain, allexport] = ghDirs(expectSharedParsesMatchAlone(command, 1));
		expect(plain).not.toEqual(allexport);
	});

	it("gives each core the dirs its own isDir gives, sharing a walk only where they agree (#7755)", () => {
		const command = `bash -c 'cd /t; gh x'`;
		const ghAt = (isDir: (p: string) => boolean) => {
			const dirs: unknown[] = [];
			walkCommands(
				parseCommand(command, {}),
				(cmd) => {
					for (const run of cmd.runs())
						if (run.words[0] === "gh") dirs.push(run.dirs());
				},
				{ ...WALK_PORTS, isDir },
			);
			return dirs;
		};
		const isT = (p: string) => p === "/t";
		const none = () => false;
		const alone = [ghAt(isT), ghAt(none)];
		expect(alone[0]).not.toEqual(alone[1]);
		expect(
			withScriptParseMemo(() => [ghAt(isT), ghAt(none), ghAt(isT)]),
		).toEqual([...alone, alone[0]]);
	});
});
