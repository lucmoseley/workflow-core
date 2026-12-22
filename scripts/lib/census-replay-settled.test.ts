// @vitest-environment node

import { describe, expect, it } from "vitest";
import { PayloadFault, payloadsOf, replaySettled } from "./census-replay.mts";
import {
	buildEchoing,
	commit,
	dir,
	named,
	replay,
	shaOf,
} from "./census-replay-testkit.ts";
import { CeilingPassed, type GitCeiling, NO_CEILING } from "./git-ceiling.js";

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
});
