// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import {
	buildCanary,
	freshLevelSandbox,
	git,
} from "./lib/level-main-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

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

it("re-marks a session listed before its writer ran, then marked by the old writer before the fast-forward", () => {
	const files = seedCanary();
	landOnMain(buildMovedMarkerFiles(files));
	const oldMarker = path.join(
		sb.worktree,
		".claude",
		"tmp",
		"markers",
		".self-plugin-loaded-s-slow",
	);
	const refHook = path.resolve(
		sb.main,
		path.join(
			git(sb.main, "rev-parse", "--git-path", "hooks"),
			"reference-transaction",
		),
	);
	fs.mkdirSync(path.dirname(refHook), { recursive: true });
	fs.writeFileSync(
		refHook,
		`#!/bin/sh\n[ "$1" = prepared ] && grep -q ' refs/heads/main$' && printf %s ${shellQuote(path.join(sb.main, "self-plugin"))} > ${shellQuote(oldMarker)}\nexit 0\n`,
		{ mode: 0o755 },
	);
	let listed = 0;
	const listSessions = () => {
		listed += 1;
		return live("s-slow")();
	};

	expect(pass({ listSessions })).toMatchObject({
		status: "forwarded",
		late: null,
	});
	expect(listed).toBe(2);
	expect(fs.existsSync(oldMarker)).toBe(true);
	expect(canaryPasses("s-slow")).toBe(true);
});

it("gives no marker to a session the current canary already refuses", () => {
	const files = seedCanary();
	landOnMain(buildMovedMarkerFiles(files));

	expect(pass({ listSessions: live("s-unloaded") }).status).toBe("forwarded");
	expect(fs.existsSync(writerLog())).toBe(false);
	expect(canaryPasses("s-unloaded")).toBe(false);
});

it("runs no re-mark where the fast-forward changes none of the canary's files", () => {
	seedCanary();
	startSession("s-live");
	landOnMain({ "hook.js": "v2\n" });
	let listed = 0;
	const listSessions = () => {
		listed += 1;
		return { sessions: [] };
	};

	expect(pass({ listSessions }).status).toBe("forwarded");
	expect(listed).toBe(0);
	expect(fs.existsSync(writerLog())).toBe(false);
});
