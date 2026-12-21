// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { buildReport, renderOutcome } from "./lib/level-main.js";
import { buildCanary, freshLevelSandbox } from "./lib/level-main-testkit.ts";

const lv = freshLevelSandbox();
const { sb, landOnMain, pass } = lv;
const {
	writerLog,
	seedCanary,
	buildMovedMarkerFiles,
	startSession,
	canaryPasses,
	live,
} = buildCanary(lv);

it("re-marks a live session before a fast-forward that moves its marker path, so its next canary call passes (#4711)", () => {
	const files = seedCanary();
	startSession("s-old");
	const moved = landOnMain(buildMovedMarkerFiles(files));

	expect(pass({ listSessions: live("s-old") })).toMatchObject({
		status: "forwarded",
		head: moved,
	});
	expect(
		fs.readFileSync(
			path.join(
				sb.worktree,
				".claude",
				"tmp",
				"markers",
				".self-plugin-v2-s-old",
			),
			"utf8",
		),
	).toBe(path.join(sb.main, "self-plugin"));
	expect(fs.readFileSync(writerLog(), "utf8")).toBe(`${sb.worktree}\n`);
	expect(canaryPasses("s-old")).toBe(true);
});

it("re-marks a session that starts under the old writer after the pass lists sessions, so its next canary call passes (#4734)", () => {
	const files = seedCanary();
	startSession("s-old");
	landOnMain(buildMovedMarkerFiles(files));
	const listings: string[][] = [["s-old"], ["s-old", "s-new", "s-unloaded"]];
	const listSessions = () => {
		const ids = listings.shift() ?? [];
		if (listings.length === 1) startSession("s-new");
		return live(...ids)();
	};

	const o = pass({ listSessions });

	expect(o).toMatchObject({ status: "forwarded", late: null });
	expect(listings).toEqual([]);
	expect(canaryPasses("s-new")).toBe(true);
	expect(canaryPasses("s-unloaded")).toBe(false);
});

it("warns, and exits 1, where the sessions that started during the re-mark could not be listed after the fast-forward", () => {
	const o = {
		status: "forwarded" as const,
		from: "a".repeat(40),
		head: "b".repeat(40),
		late: { why: "the oracle is down" },
		remoteError: null,
		discarded: [],
		install: { installed: false },
	};

	expect(renderOutcome(o, Date.now())[1]).toMatch(
		/^warning: the sessions that started during the canary re-mark could not be re-marked, .*: the oracle is down$/,
	);
	expect(buildReport(sb.main, o, { now: Date.now(), quiet: false }).code).toBe(
		1,
	);
});

it("names each session that started during the re-mark and is still refused after the fast-forward", () => {
	const lines = renderOutcome(
		{
			status: "forwarded",
			from: "a".repeat(40),
			head: "b".repeat(40),
			late: {
				stranded: [
					{ sessionId: "s-new", projectDir: "/w", refusal: "no marker" },
				],
			},
			remoteError: null,
			discarded: [],
			install: { installed: false },
		},
		Date.now(),
	);

	expect(lines.slice(1)).toEqual([
		"warning: 1 session(s) that started during the canary re-mark are refused by the new canary even after re-marking — end and restart each:",
		"  session s-new in /w — no marker",
	]);
});
