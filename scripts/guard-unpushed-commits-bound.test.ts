// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	commit,
	ledger,
	root,
	run,
} from "./lib/guard-unpushed-commits-testkit.ts";
import { buildBashCall } from "./lib/transcript-testkit.ts";

describe("the bound", () => {
	it("passes the re-stop: each commit is warned about once", () => {
		ledger([commit("mine")]);
		expect(run()?.decision).toBe("block");
		expect(run()).toBeNull();
	});

	it("warns again when a new commit lands, naming every unpushed one", () => {
		const a = commit("older");
		ledger([a]);
		expect(run()?.decision).toBe("block");
		const b = commit("newer");
		ledger([a, b]);
		const out = run();
		expect(out?.reason).toContain("2 commit(s)");
		expect(out?.reason).toContain("older");
	});

	it("stops at three blocks a session", () => {
		const shas: string[] = [];
		for (let i = 0; i < 4; i++) {
			shas.push(commit(`c${String(i)}`));
			ledger(shas);
			const out = run();
			if (i < 3) expect(out?.decision).toBe("block");
			else expect(out).toBeNull();
		}
	});

	const handoff = "waiting: the suite run will wake this session.";

	function transcript(launchOut: boolean): string {
		const file = path.join(path.dirname(root), "transcript.jsonl");
		const lines: unknown[] = [
			{ type: "user", message: { content: [{ type: "text", text: "go" }] } },
			buildBashCall("sleep 60", "toolu_launch01", {
				input: { run_in_background: true },
			}),
		];
		if (!launchOut)
			lines.push({
				type: "user",
				message: {
					content: [
						{
							type: "text",
							text: "<task-notification><tool-use-id>toolu_launch01</tool-use-id></task-notification>",
						},
					],
				},
			});
		fs.writeFileSync(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
		return file;
	}

	it("passes over a `waiting:` hand-off with a launch out, and warns on the turn after", () => {
		ledger([commit("mine")]);
		expect(run(handoff, transcript(true))).toBeNull();
		expect(run()?.decision).toBe("block");
	});

	it("warns on a `waiting:` resting on nothing still running", () => {
		ledger([commit("mine")]);
		expect(run(handoff, transcript(false))?.decision).toBe("block");
	});
});
