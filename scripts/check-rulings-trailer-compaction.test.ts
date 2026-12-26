// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { installRulingsTrailerHook } from "./lib/commit-msg-testkit.ts";
import { buildEntry } from "./lib/rulings-testkit.ts";
import {
	buildCall,
	buildTrailerKit,
	READ_ONCE,
	SID,
	withLine,
} from "./lib/rulings-trailer-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

describe("a compaction while a commit's tests run (#8591)", () => {
	const { commitFromShell, dir, git, land, start, write, writeTranscript } =
		buildTrailerKit(installRulingsTrailerHook);
	const editFar = (text: string) => write("g.md", withLine(20, text));

	const startWithTests = (alsoRuns: readonly string[] = []) => {
		write(".claude/workflow-core.json", [
			JSON.stringify({ commands: { test: "sh compact.sh" } }),
		]);
		write("compact.sh", [
			`cd ${shellQuote(dir())}`,
			`echo ${shellQuote(JSON.stringify({ session_id: SID }))} | bash ${shellQuote(path.join(__dirname, "clear-rule-latch.sh"))}`,
			...alsoRuns,
			"touch .git/tests-ran",
		]);
		start([buildEntry("R1", { governs: ["g.md"] })]);
	};
	const command = `${shellQuote(process.execPath)} ${shellQuote(path.join(__dirname, "commit-paths.js"))} -m "$MESSAGE" -- g.md`;
	const landTested = () => {
		writeTranscript(null, [buildCall("main-1", command)]);
		return commitFromShell("Edit", command);
	};
	const ranTests = () => fs.existsSync(path.join(dir(), ".git", "tests-ran"));

	it("lands the commit whose rulings were read before the tests, and shows them to the next one", () => {
		startWithTests();
		editFar("one");
		const first = landTested();
		expect(first.status).toBe(3);
		expect(first.out).toContain(READ_ONCE);
		expect(ranTests()).toBe(false);
		const r = landTested();
		expect(r.out).not.toContain(READ_ONCE);
		expect(r.status).toBe(0);
		expect(ranTests()).toBe(true);
		editFar("two");
		const next = landTested();
		expect(next.status).toBe(3);
		expect(next.out).toContain(READ_ONCE);
	});

	it("still refuses in the hook a ruling tied beside the change while the tests ran", async () => {
		const ties = ".claude/rulings/anchors.jsonl";
		startWithTests([
			`echo ${shellQuote(JSON.stringify({ path: "g.md", text: "line 19", ids: ["R1"] }))} > ${ties}`,
			`git add ${ties}`,
			`git commit -q --no-verify -m Tie -- ${ties}`,
		]);
		editFar("one");
		const first = await land();
		expect(first.status).toBe(1);
		expect(first.out).toContain(READ_ONCE);
		const r = landTested();
		expect(ranTests()).toBe(true);
		expect(r.status).toBe(3);
		expect(r.out).toContain("trailer naming R1\n");
		expect(git(["log", "-1", "--format=%s"]).out).toBe("Tie\n");
	});
});
