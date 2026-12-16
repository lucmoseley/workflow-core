// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	classifyTouchedRow,
	isReplayAsked,
	remedyOf,
	replayVerdicts,
} from "./census-row.mts";
import type { GitCeiling } from "./git-ceiling.js";
import { CeilingPassed, NO_CEILING } from "./git-ceiling.js";
import { identityRepoTemplate } from "./git-fixture.ts";
import { gitIn, writeIn } from "./repo-tree-testkit.ts";

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "census-row-test-"));
	identityRepoTemplate(dir);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const commit = (file: string, body: string) => {
	writeIn(dir, file, body);
	gitIn(dir, "add", "-A");
	gitIn(dir, "commit", "-q", "-m", file);
};

const shaOf = (rev: string) => gitIn(dir, "rev-parse", rev).trim();

const buildReading = (name: string, key: string) => ({
	name,
	argv: [
		"node",
		"-e",
		`process.stdout.write(String(require("./scripts/data.json").${key}))`,
	],
	stdin: "",
});

const buildTip = () => ({ sha: shaOf("HEAD"), rev: "HEAD" });

describe("classifyTouchedRow (#7746)", () => {
	const payloads = [buildReading("a", "a")];

	it("reads a moved digest as moved", () => {
		expect(
			classifyTouchedRow("g.js", { was: "1", now: "2", unhashed: true }, []),
		).toEqual({ move: "moved" });
	});

	it("reads a quiet digest reached only through hashed files as still", () => {
		expect(
			classifyTouchedRow(
				"g.js",
				{ was: "1", now: "1", unhashed: false },
				payloads,
			),
		).toEqual({ move: "still" });
	});

	it("asks a replay of a quiet row reached through an unhashed file", () => {
		expect(
			classifyTouchedRow(
				"g.js",
				{ was: "1", now: "1", unhashed: true },
				payloads,
			),
		).toMatchObject({ move: "replay", payloads: [{ name: "a" }] });
	});

	it("leaves such a row with no payloads unchecked", () => {
		expect(
			classifyTouchedRow("g.js", { was: "1", now: "1", unhashed: true }, []),
		).toEqual({ move: "unchecked" });
	});
});

describe("replayVerdicts' unreplayable rows (#7996)", () => {
	const rows = {
		"scripts/no-anchor.js": { payloads: [buildReading("a", "a")] },
		"scripts/no-payloads.js": { anchoredAt: "abc", payloads: [] },
		"scripts/fault.js": { anchoredAt: "abc", payloads: {} },
		"scripts/ok.js": { anchoredAt: "abc", payloads: [buildReading("a", "a")] },
	};

	const noTip = { sha: "0".repeat(40), rev: "HEAD" };

	it("gives each row it cannot replay the reason, and leaves the rest to replay", () => {
		const { verdicts } = replayVerdicts(dir, null, rows, {
			ceiling: NO_CEILING,
		});
		expect(verdicts["scripts/no-anchor.js"]).toEqual({ why: "no-anchor" });
		expect(verdicts["scripts/no-payloads.js"]).toEqual({ why: "no-payloads" });
		expect(verdicts["scripts/fault.js"]).toMatchObject({
			why: "payload-fault",
		});
		expect(verdicts["scripts/ok.js"]).toEqual({ why: "unreplayed" });
	});

	it("throws an unreadable payload before any replay when asked to refuse it", () => {
		expect(() =>
			replayVerdicts(dir, noTip, rows, {
				ceiling: NO_CEILING,
				refuseFault: true,
			}),
		).toThrow("scripts/fault.js's payloads is not a list");
	});
});

describe("isReplayAsked (#7775)", () => {
	it("asks a replay of a quiet row, and of a moved row whose digest is not its anchor's", () => {
		const row = { digest: "a" };
		expect(isReplayAsked("replay", "a", row)).toBe(true);
		expect(isReplayAsked("moved", "b", row)).toBe(true);
		expect(isReplayAsked("moved", "a", row)).toBe(false);
		expect(isReplayAsked("moved", null, row)).toBe(false);
		expect(isReplayAsked("still", "b", row)).toBe(false);
	});
});

describe("remedyOf (#7996)", () => {
	it("names the rows' own re-anchor command in every remedy that moves an anchor", () => {
		for (const owed of ["re-anchor", "verdict"] as const)
			expect(
				remedyOf(owed, ["scripts/a.js", "scripts/b.js"], { anchors: "x.json" }),
			).toContain("--rebaseline --only scripts/a.js,scripts/b.js");
		expect(
			remedyOf("payloads", ["scripts/a.js"], { anchors: "x.json" }),
		).not.toContain("--rebaseline");
	});
});

describe("replayVerdicts (#7996)", () => {
	const twoPayloads = () => {
		commit("scripts/data.json", '{ "a": 1, "b": 1 }\n');
		const anchor = shaOf("HEAD");
		commit("scripts/data.json", '{ "a": 2, "b": 1 }\n');
		return anchor;
	};

	it("says, per row, whether its payloads print as they did at its anchor", () => {
		const anchor = twoPayloads();
		const { verdicts, passed } = replayVerdicts(
			dir,
			buildTip(),
			{
				"scripts/a.js": {
					anchoredAt: anchor,
					payloads: [buildReading("a", "a")],
				},
				"scripts/b.js": {
					anchoredAt: anchor,
					payloads: [buildReading("b", "b")],
				},
				"scripts/lost.js": {
					anchoredAt: "0".repeat(40),
					payloads: [buildReading("b", "b")],
				},
			},
			{ ceiling: NO_CEILING },
		);
		expect(passed).toBeNull();
		expect(verdicts).toEqual({
			"scripts/a.js": {
				why: "own-moved",
				payloads: ["a"],
				moved: [expect.objectContaining({ name: "a" })],
			},
			"scripts/b.js": { why: "unchanged" },
			"scripts/lost.js": { why: "anchor-absent" },
		});
	});

	it("replays a row against the base its caller names, such as a commit's parent", () => {
		twoPayloads();
		const { verdicts } = replayVerdicts(
			dir,
			buildTip(),
			{
				"scripts/a.js": {
					anchoredAt: `${shaOf("HEAD")}^`,
					payloads: [buildReading("a", "a")],
				},
			},
			{ ceiling: NO_CEILING },
		);
		expect(verdicts).toEqual({
			"scripts/a.js": {
				why: "own-moved",
				payloads: ["a"],
				moved: [expect.objectContaining({ name: "a" })],
			},
		});
	});

	const classOf = (was: string, now: string, ownMoved: boolean) => {
		commit("scripts/data.json", JSON.stringify({ a: was }));
		const anchor = shaOf("HEAD");
		commit("scripts/data.json", JSON.stringify({ a: now }));
		return replayVerdicts(
			dir,
			buildTip(),
			{
				"scripts/a.js": {
					anchoredAt: anchor,
					payloads: [buildReading("a", "a")],
				},
			},
			{ ceiling: NO_CEILING, ownMoved: () => ownMoved },
		).verdicts["scripts/a.js"]?.why;
	};

	it("reads a wording move with its own code still as reworded (#8179)", () => {
		expect(classOf("Say x", "List x", false)).toBe("reworded");
	});

	it("reads a wording move with its own code moved as own-moved (#8179)", () => {
		expect(classOf("Say x", "List x", true)).toBe("own-moved");
	});

	it("reads stdout going from empty to not as an outcome move (#8179)", () => {
		expect(classOf("", "x", false)).toBe("outcome-moved");
	});

	it("reads a JSON decision flip as an outcome move (#8179)", () => {
		expect(
			classOf('{"decision":"block","reason":"r"}', '{"reason":"r"}', false),
		).toBe("outcome-moved");
	});

	it("reads a JSON reason reworded as wording (#8179)", () => {
		expect(
			classOf(
				'{"decision":"block","reason":"r"}',
				'{"decision":"block","reason":"s"}',
				false,
			),
		).toBe("reworded");
	});

	it("names every replayable row unreplayed when the ceiling passes on the anchor read", () => {
		const anchor = twoPayloads();
		const passing = new CeilingPassed("passed before a read");
		const ceiling: GitCeiling = {
			git: (args, opts, asked) => {
				if (asked === "git cat-file --batch-check") throw passing;
				return NO_CEILING.git(args, opts, asked);
			},
			msLeft: () => Number.POSITIVE_INFINITY,
		};
		expect(
			replayVerdicts(
				dir,
				buildTip(),
				{
					"scripts/a.js": {
						anchoredAt: anchor,
						payloads: [buildReading("a", "a")],
					},
					"scripts/none.js": { anchoredAt: anchor, payloads: [] },
				},
				{ ceiling },
			),
		).toEqual({
			verdicts: {
				"scripts/none.js": { why: "no-payloads" },
				"scripts/a.js": { why: "unreplayed" },
			},
			passed: passing,
		});
	});
});
