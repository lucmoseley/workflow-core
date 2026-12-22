// @vitest-environment node
// full-sweep-only: #6064

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { writeCommitDeny } from "./lib/count-guard-fires-cli-testkit.ts";
import {
	corpus,
	run,
	setUpFireCorpus,
} from "./lib/count-guard-fires-testkit.ts";

describe("the CLI, run as a command", () => {
	setUpFireCorpus();

	it("refuses a --dir with no path after it, rather than reading the cwd", () => {
		const { err, code } = run(["--dir"]);
		expect(code).toBe(2);
		expect(err).toContain("--dir needs a value");
	});

	it("says an unreadable corpus out loud instead of printing zeroes", () => {
		const { err, code } = run(["--dir", path.join(corpus, "nope")]);
		expect(code).toBe(2);
		expect(err).toContain("Cannot read transcripts in");
	});

	it("reports every keyed guard as never fired against an empty corpus", () => {
		const { out, code } = run(["--dir", corpus]);
		expect(code).toBe(0);
		expect(out).toContain("CORPUS  0 transcripts");
		expect(out).toContain("FIRED (0)");
		expect(out).toContain("guard-dispatch.js");
		expect(out).toContain("may be a guard working by deterrence");
	});

	it("counts a real deny out of a transcript and names its date", () => {
		writeCommitDeny();
		const { out } = run(["--dir", corpus]);
		expect(out).toContain("1         1  2026-08-17  guard-dispatch.js");
		expect(out).toContain("sweeps-dirty 1");
	});

	it("counts the settings canary's refusal under its own subject (#2473)", () => {
		fs.writeFileSync(
			path.join(corpus, "s1.jsonl"),
			`${JSON.stringify({
				type: "user",
				uuid: "u1",
				timestamp: "2026-10-22T09:00:00.000Z",
				message: {
					content: [
						{
							type: "tool_result",
							is_error: true,
							content:
								'PreToolUse:Bash hook error: ["$CLAUDE_PROJECT_DIR"/scripts/self-plugin-canary.sh]: Refused: the wfc-self self-plugin did not load in this session, so none of workflow-core\'s guards are running here.',
						},
					],
				},
			})}\n`,
		);
		const { out } = run(["--dir", corpus]);
		expect(out).toContain("1         1  2026-10-22  self-plugin-canary.sh");
		expect(out).toContain("self-plugin-not-loaded 1");
	});

	it("leads the candidate table with the one the registry flags", () => {
		const { out } = run(["--dir", corpus]);
		const first = out.slice(out.indexOf("PROVEN   +CLI")).split("\n")[1];
		expect(first).toContain("C4ii");
	});

	it("emits parseable JSON under --json, carrying the corpus it read", () => {
		writeCommitDeny();
		const { out, code } = run(["--dir", corpus, "--json"]);
		expect(code).toBe(0);
		const parsed = JSON.parse(out);
		expect(parsed.corpus).toMatchObject({ dirs: [corpus], transcripts: 1 });
		const dispatch = parsed.guards.find(
			(g: { key: string }) => g.key === "guard-dispatch.js",
		);
		expect(dispatch).toMatchObject({ total: 1, byRoute: { deny: 1 } });
	});

	it("counts mentions separately under --mentions, so the ratio is reproducible", () => {
		fs.writeFileSync(
			path.join(corpus, "s2.jsonl"),
			`${JSON.stringify({
				type: "user",
				uuid: "u2",
				toolUseResult: {
					stdout:
						"return 'This commit form sweeps in every dirty tracked file' + why;",
				},
			})}\n`,
		);
		const { out } = run(["--dir", corpus, "--mentions"]);
		expect(out).toContain("MENTIONS");
		expect(out).toContain(
			"guard-dispatch.js  [PreToolUse:Bash|Write|Edit|NotebookEdit|Skill|Read|Glob|ListAgents|Agent|Task, PostToolUse:Bash|Read|Write|Edit|NotebookEdit|WebFetch|WebSearch]  (1 mention(s))",
		);
	});
});
