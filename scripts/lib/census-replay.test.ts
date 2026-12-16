// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	entryProgramsOf,
	isRefusal,
	outcomeText,
	PayloadFault,
	payloadsOf,
	replaySettled,
} from "./census-replay.mts";
import type { GitCeiling } from "./git-ceiling.js";
import { CeilingPassed, NO_CEILING } from "./git-ceiling.js";
import { identityRepoTemplate } from "./git-fixture.ts";
import { gitIn, writeIn } from "./repo-tree-testkit.ts";

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "census-replay-test-"));
	identityRepoTemplate(dir);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const commit = (file: string, body: string) => {
	writeIn(dir, file, body);
	gitIn(dir, "add", "-A");
	gitIn(dir, "commit", "-q", "-m", file);
};

const buildEchoing = (name: string, script: string, extra = {}) => ({
	name,
	argv: ["node", "-e", script],
	stdin: "",
	...extra,
});

const shaOf = (rev: string) => gitIn(dir, "rev-parse", rev).trim();

const named = (moved: Record<string, { name: string }[]>) =>
	Object.fromEntries(
		Object.entries(moved).map(([rel, at]) => [rel, at.map((m) => m.name)]),
	);

const settle = (payloads: unknown[], anchor = shaOf("HEAD^")) =>
	replaySettled(
		dir,
		{ sha: shaOf("HEAD"), rev: "HEAD" },
		{
			"scripts/guard.js": {
				anchor,
				payloads: payloadsOf("scripts/guard.js", payloads),
			},
		},
		{ ceiling: NO_CEILING },
	).moved;

const replay = (payloads: unknown[], anchor = shaOf("HEAD^")) =>
	named(settle(payloads, anchor));

const PRINTS_OUT = `const o = JSON.parse(require("node:fs").readFileSync("scripts/out.json", "utf8"));
process.stdout.write(o.out);
process.exitCode = o.exit;`;

const outcomesOf = (
	was: { exit: number; out: string },
	now: { exit: number; out: string },
) => {
	commit("scripts/out.json", JSON.stringify(was));
	commit("scripts/out.json", JSON.stringify(now));
	const [moved] =
		settle([buildEchoing("out", PRINTS_OUT)])["scripts/guard.js"] ?? [];
	if (!moved) throw new Error("the payload's output did not move");
	return moved;
};

describe("a moved payload's outcome (#8179)", () => {
	it("reads the exit, whether stdout is empty, the control fields and which told-fields are present", () => {
		expect(
			outcomesOf(
				{ exit: 2, out: "refused" },
				{
					exit: 0,
					out: '{"decision":"block","reason":"no","hookSpecificOutput":{"additionalContext":"x"}}',
				},
			),
		).toEqual({
			name: "out",
			was: { exit: "2", stdout: true, controls: {}, told: [] },
			now: {
				exit: "0",
				stdout: true,
				controls: { decision: '"block"' },
				told: ["reason", "additionalContext"],
			},
		});
	});

	it("reads a non-zero exit, a block and a deny as refusals, and nothing else", () => {
		const { was, now } = outcomesOf(
			{ exit: 2, out: "" },
			{ exit: 0, out: '{"decision":"block"}' },
		);
		expect([isRefusal(was), isRefusal(now)]).toEqual([true, true]);
		const denied = outcomesOf(
			{ exit: 0, out: '{"hookSpecificOutput":{"permissionDecision":"deny"}}' },
			{ exit: 0, out: '{"reason":"x"}' },
		);
		expect([isRefusal(denied.was), isRefusal(denied.now)]).toEqual([
			true,
			false,
		]);
	});

	it("gives one text to two outputs differing only in wording", () => {
		const { was, now } = outcomesOf(
			{ exit: 0, out: '{"reason":"a"}' },
			{ exit: 0, out: '{"reason":"b"}' },
		);
		expect(outcomeText(was)).toBe(outcomeText(now));
	});
});

describe("payloadsOf (#7020)", () => {
	it("reads a row with no payloads as none", () => {
		expect(payloadsOf("g.js", undefined)).toEqual([]);
	});

	it.each([
		["not a list", {}, "g.js's payloads is not a list"],
		["no name", [{ argv: ["x"], stdin: "" }], "payload 1 has no name"],
		[
			"a repeated name",
			[
				{ name: "a", argv: ["x"], stdin: "" },
				{ name: "a", argv: ["x"], stdin: "" },
			],
			"payload 2 repeats the name a",
		],
		["an empty argv", [{ name: "a", argv: [], stdin: "" }], "no argv"],
		["no stdin", [{ name: "a", argv: ["x"] }], "(a) has no stdin"],
		[
			"an env of non-strings",
			[{ name: "a", argv: ["x"], stdin: "", env: { N: 1 } }],
			"env of non-strings",
		],
		[
			"a shell naming no program path",
			[{ name: "a", argv: ["sh", "-c", "echo scripts/x.js"], stdin: "" }],
			"(a) runs a shell naming no program path",
		],
		[
			"a mask that is no regex",
			[{ name: "a", argv: ["x"], stdin: "", mask: ["("] }],
			"has a mask that is no regex: (",
		],
	])("refuses %s", (_, raw, message) => {
		expect(() => payloadsOf("g.js", raw)).toThrow(PayloadFault);
		expect(() => payloadsOf("g.js", raw)).toThrow(message);
	});
});

describe("entryProgramsOf (#7479)", () => {
	it("reads the program each payload's argv runs, past node's own flags", () => {
		expect(
			entryProgramsOf([
				{ argv: ["node", "scripts/guard-dispatch.js", "--only", "g"] },
				{ argv: ["node", "--no-warnings", "./scripts/run.js"] },
				{ argv: ["scripts/guard.sh"] },
			]),
		).toEqual([
			"scripts/guard-dispatch.js",
			"scripts/run.js",
			"scripts/guard.sh",
		]);
	});

	it("steps over a flag's value to the program it runs (#8059)", () => {
		expect(
			entryProgramsOf([
				{ argv: ["node", "--require", "./scripts/pre.js", "scripts/x.js"] },
				{ argv: ["bash", "-o", "pipefail", "-c", "node scripts/y.js"] },
				{ argv: ["dash", "-c", "node scripts/z.js"] },
			]),
		).toEqual(["scripts/x.js", "scripts/y.js", "scripts/z.js"]);
	});

	it("reads no program from inline code, an absolute path or a malformed payload", () => {
		expect(
			entryProgramsOf([
				{ argv: ["node", "-e", "require('./scripts/x.js')"] },
				{ argv: ["/usr/bin/env", "x"] },
				{ argv: ["$TREE/scripts/x.js"] },
				{ name: "no argv" },
				"not a payload",
			]),
		).toEqual([]);
		expect(entryProgramsOf(undefined)).toEqual([]);
	});

	it("reads each program a sh -c script runs (#7884)", () => {
		expect(
			entryProgramsOf([
				{
					argv: [
						"sh",
						"-c",
						"git init -q \"$FIX\" && exec node scripts/guard-dispatch.js --only g; node -e 'node scripts/inline.js'",
					],
				},
				{ argv: ["/bin/sh", "-ec", "bash scripts/canary.sh 2>&1|cat"] },
				{ argv: ["bash", "scripts/bare.sh"] },
				{
					argv: ["sh", "-c", 'cd "$S/r"; node --no-warnings "$T/scripts/a.js"'],
					env: { T: "$TREE", S: "$STATE" },
				},
				{
					argv: ["sh", "-c", `T=$PWD; cd x && exec node "\${T}/scripts/b.js"`],
				},
				{
					argv: [
						"sh",
						"-c",
						'node "$S/gw.js"; node "$PWD/scripts/c.js"; cd y; node "$PWD/scripts/d.js"; cd ../scripts && node e.js; cd "$S"; node f.js',
					],
				},
			]),
		).toEqual([
			"scripts/guard-dispatch.js",
			"scripts/canary.sh",
			"scripts/bare.sh",
			"scripts/a.js",
			"scripts/b.js",
			"scripts/c.js",
			"scripts/e.js",
		]);
	});
});

describe("replaySettled past the ceiling (#7795)", () => {
	const passing = new CeilingPassed(
		"--touched-by passed its 1s ceiling before a read",
	);
	const buildCeilingPassingAt = (what: string): GitCeiling => ({
		git: (args, opts, asked) => {
			if (asked === what) throw passing;
			return NO_CEILING.git(args, opts, asked);
		},
		msLeft: () => Number.POSITIVE_INFINITY,
	});
	const twoAnchors = () => {
		commit("scripts/data.json", '{ "a": 1 }\n');
		const first = shaOf("HEAD");
		commit("scripts/data.json", '{ "a": 2 }\n');
		const second = shaOf("HEAD");
		commit("scripts/data.json", '{ "a": 3 }\n');
		const read = buildEchoing(
			"a",
			'process.stdout.write(String(require("./scripts/data.json").a))',
		);
		const rows = {
			"scripts/first.js": {
				anchor: first,
				payloads: payloadsOf("scripts/first.js", [read]),
			},
			"scripts/second.js": {
				anchor: second,
				payloads: payloadsOf("scripts/second.js", [read]),
			},
		};
		return { rows, atSecond: `git checkout its anchor ${second.slice(0, 9)}` };
	};
	const buildAt = () => ({ sha: shaOf("HEAD"), rev: "HEAD" });

	it("keeps the rows settled before the ceiling and names the rest unreplayed", () => {
		const { rows, atSecond } = twoAnchors();
		const got = replaySettled(dir, buildAt(), rows, {
			ceiling: buildCeilingPassingAt(atSecond),
		});
		expect({ ...got, moved: named(got.moved) }).toEqual({
			moved: { "scripts/first.js": ["a"] },
			unreplayed: ["scripts/second.js"],
			passed: passing,
		});
	});

	it("names every row unreplayed when the ceiling passes on the commit's own side", () => {
		const { rows } = twoAnchors();
		expect(
			replaySettled(dir, buildAt(), rows, {
				ceiling: buildCeilingPassingAt("git checkout HEAD"),
			}),
		).toEqual({
			moved: {},
			unreplayed: ["scripts/first.js", "scripts/second.js"],
			passed: passing,
		});
	});
});

describe("replaySettled (#7020)", () => {
	it("compares each row with its own anchor commit, not the tip's parent (#7775)", () => {
		commit("scripts/data.json", '{ "a": 1 }\n');
		const anchor = shaOf("HEAD");
		commit("scripts/data.json", '{ "a": 2 }\n');
		commit("scripts/other.txt", "unread\n");
		const read = buildEchoing(
			"a",
			'process.stdout.write(String(require("./scripts/data.json").a))',
		);
		expect(
			named(
				replaySettled(
					dir,
					{ sha: shaOf("HEAD"), rev: "HEAD" },
					{
						"scripts/old.js": {
							anchor,
							payloads: payloadsOf("scripts/old.js", [read]),
						},
						"scripts/new.js": {
							anchor: shaOf("HEAD^"),
							payloads: payloadsOf("scripts/new.js", [read]),
						},
					},
					{ ceiling: NO_CEILING },
				).moved,
			),
		).toEqual({ "scripts/old.js": ["a"] });
	});

	it("names only the payloads whose stdout moved between the parent and the commit", () => {
		commit("scripts/data.json", '{ "a": 1, "b": 1 }\n');
		commit("scripts/data.json", '{ "a": 2, "b": 1 }\n');
		const read = (key: string) =>
			`process.stdout.write(String(require("./scripts/data.json").${key}))`;
		expect(
			replay([buildEchoing("a", read("a")), buildEchoing("b", read("b"))]),
		).toEqual({
			"scripts/guard.js": ["a"],
		});
	});

	it("counts a changed exit as moved", () => {
		commit("scripts/code.txt", "0\n");
		commit("scripts/code.txt", "3\n");
		expect(
			replay([
				buildEchoing(
					"exit",
					'process.exit(Number(require("node:fs").readFileSync("scripts/code.txt", "utf8")))',
				),
			]),
		).toEqual({ "scripts/guard.js": ["exit"] });
	});

	it("fills $TREE and $STATE in stdin, env and files, the same paths on both sides", () => {
		commit("scripts/a.txt", "1\n");
		commit("scripts/a.txt", "2\n");
		const script = `const fs = require("node:fs");
const input = JSON.parse(fs.readFileSync(0, "utf8"));
process.stdout.write([input.cwd === process.cwd(), process.env.WHERE === process.env.CLAUDE_PROJECT_DIR, fs.readFileSync(process.env.NOTE, "utf8")].join(" "));`;
		expect(
			replay([
				buildEchoing("paths", script, {
					stdin: { cwd: "$TREE" },
					env: { WHERE: "$TREE", NOTE: "$STATE/note.txt" },
					files: { "note.txt": "at $TREE" },
				}),
			]),
		).toEqual({});
	});

	it("gives a payload the same $STATE at the commit as at its anchor, whatever rows run beside it, the pair of 'names only the payloads whose stdout moved' (#7857)", () => {
		commit("scripts/a.txt", "1\n");
		const first = shaOf("HEAD");
		commit("scripts/a.txt", "2\n");
		commit("scripts/b.txt", "1\n");
		const quote = buildEchoing(
			"quote",
			"process.stdout.write(process.env.AT)",
			{
				env: { AT: "$STATE" },
			},
		);
		const steady = buildEchoing("steady", 'process.stdout.write("same")');
		expect(
			named(
				replaySettled(
					dir,
					{ sha: shaOf("HEAD"), rev: "HEAD" },
					{
						"scripts/first.js": {
							anchor: first,
							payloads: payloadsOf("scripts/first.js", [steady]),
						},
						"scripts/second.js": {
							anchor: shaOf("HEAD^"),
							payloads: payloadsOf("scripts/second.js", [quote]),
						},
					},
					{ ceiling: NO_CEILING },
				).moved,
			),
		).toEqual({});
	});

	it("writes a file opening on #! executable, a stub a payload's env can name (#7476)", () => {
		commit("scripts/a.txt", "1\n");
		commit("scripts/a.txt", "2\n");
		const runStub = `const r = require("node:child_process").spawnSync(process.env.STUB, { encoding: "utf8" });
process.stdout.write(String(r.error?.code ?? r.stdout));`;
		expect(
			replay([
				buildEchoing("stub", runStub, {
					env: { STUB: "$STATE/bin/stub" },
					files: { "bin/stub": "#!/bin/sh\ncat $TREE/scripts/a.txt\n" },
				}),
				buildEchoing("plain", runStub, {
					env: { STUB: "$STATE/bin/plain" },
					files: { "bin/plain": "cat $TREE/scripts/a.txt\n" },
				}),
			]),
		).toEqual({ "scripts/guard.js": ["stub"] });
	});

	it("gives each payload a fresh state directory on each side", () => {
		commit("scripts/a.txt", "1\n");
		commit("scripts/a.txt", "2\n");
		const latch = `const fs = require("node:fs"), p = process.env.TMPDIR + "/latch";
process.stdout.write(fs.existsSync(p) ? "latched" : "first"); fs.writeFileSync(p, "");`;
		expect(
			replay([buildEchoing("one", latch), buildEchoing("two", latch)]),
		).toEqual({});
	});

	it("compares stdout with each mask's matches replaced", () => {
		commit("scripts/a.txt", "1\n");
		commit("scripts/a.txt", "2\n");
		const tagged =
			'process.stdout.write("tag " + Math.random().toString(16).slice(2))';
		expect(
			replay([
				buildEchoing("masked", tagged, { mask: ["tag [0-9a-f]+"] }),
				buildEchoing("bare", tagged),
			]),
		).toEqual({ "scripts/guard.js": ["bare"] });
	});

	it("refuses, naming the payload and the reason it gives on stderr, one that did not finish (#7020, #7752)", () => {
		commit("scripts/a.txt", "1\n");
		commit("scripts/a.txt", "2\n");
		const fault = (() => {
			try {
				replay([
					buildEchoing(
						"dies",
						"process.stderr.write('re-aim it\\n'); process.kill(process.pid, 'SIGKILL')",
					),
				]);
			} catch (e) {
				return e;
			}
			return null;
		})();
		expect(fault).toBeInstanceOf(PayloadFault);
		expect(fault).toHaveProperty(
			"message",
			"scripts/guard.js's payload dies did not finish at HEAD: killed by SIGKILL: re-aim it",
		);
	});

	it("leaves no clone of its own behind", () => {
		commit("scripts/a.txt", "1\n");
		commit("scripts/a.txt", "2\n");
		replay([buildEchoing("a", "1")]);
		expect(
			fs
				.readdirSync(os.tmpdir())
				.filter((b) => b.startsWith(`census-replay-${process.pid}-`)),
		).toEqual([]);
	});
});
