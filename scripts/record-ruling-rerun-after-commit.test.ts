// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildAsk,
	buildSaid,
	buildTyped,
} from "./lib/approval-accepts-testkit.ts";
import { DECLINES_REL } from "./lib/declines.mts";
import { transcriptPath } from "./lib/project-slug.js";
import {
	countCommits,
	describeStoppedAfter,
	git,
	oweRound,
	readRows,
} from "./lib/record-ruling-rerun-testkit.ts";
import {
	dir,
	RULING,
	run,
	runKilledAfter,
	stubs,
	writeFile,
} from "./lib/record-ruling-testkit.ts";

describeStoppedAfter([
	["the commit is made", "commit-paths.js", "R12-1"],
	["the first notice is posted", "issue comment 40", "R12-1"],
	["the last notice is posted", "issue comment 41", "R12-1"],
	["the build ticket is filed", "file-issue.js", "R12-1"],
	["the build ticket's debt is cleared", "ruling-owed-s1", "R12-1"],
]);

describe("a second run after a kill, with a finding accepted (#8589)", () => {
	it("closes an accepted finding a killed run left open", () => {
		const row = {
			id: "D9-1",
			ticket: 9,
			paths: ["site/suspects.html"],
			route: "code-review",
			finding: "too dark",
			disposition: "declined",
			reason: "costs more than it saves",
			acceptedBy: "",
			date: "2026-12-21",
		};
		writeFile(DECLINES_REL, `${JSON.stringify(row)}\n`);
		git("add", ".");
		git("commit", "-qm", "declines");
		oweRound();
		const file = transcriptPath(path.join(stubs, "config"), dir, "s1");
		fs.mkdirSync(path.dirname(file), { recursive: true });
		const chat = [buildSaid(buildAsk(1, "D9-1: a")), buildTyped("Q1 yes")];
		fs.writeFileSync(file, chat.map((r) => `${JSON.stringify(r)}\n`).join(""));
		const args = [...RULING, "--question", "1", "--accepts", "D9-1"];
		const killed = runKilledAfter(
			path.join(dir, ".claude/rulings/register.jsonl"),
			args,
		);
		expect(killed.signal, killed.stdout + killed.stderr).toBe("SIGKILL");
		expect(readRows(DECLINES_REL)[0]?.acceptedBy).toBe("");
		const second = run(args);
		expect(second.status, second.stderr).toBe(0);
		expect(readRows(DECLINES_REL)[0]?.acceptedBy).toMatch(/^R12-1, /);
		expect(git("status", "--porcelain", "--", ".claude/rulings")).toBe("");
		expect(countCommits()).toBe(1);
	});
});
