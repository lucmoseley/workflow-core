// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { keptSpawn } from "./lib/kept-spawn.js";
import { writeBuildTranscript } from "./lib/resume-io-fake.ts";

const SCRIPT = path.join(__dirname, "count-sonnet-builds.mts");
const SONNET = { model: "claude-sonnet-5-6", effort: "medium" };
const SINCE = "2026-12-20T00:00:00Z";
const AT = "2026-12-21T00:00:00Z";

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "count-sonnet-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function session(name: string, opts = {}, agentType = "code-reviewer") {
	writeBuildTranscript(path.join(dir, `${name}.jsonl`), {
		...SONNET,
		at: AT,
		messageId: name,
		...opts,
	});
	const agents = path.join(dir, name, "subagents");
	fs.mkdirSync(agents, { recursive: true });
	fs.writeFileSync(
		path.join(agents, "agent-1.meta.json"),
		JSON.stringify({ agentType }),
	);
}

const run = (at = dir) =>
	keptSpawn("boundary").spawnSync(
		process.execPath,
		[SCRIPT, "--dir", at, "--since", SINCE],
		{
			encoding: "utf8",
			env: {
				...process.env,
				CLAUDE_PROJECT_DIR: dir,
				WFC_NOW: "2027-01-01T00:00:00Z",
			},
		},
	);

it("counts the reviewed build sessions started on Sonnet 5.6 medium, a resumed copy once", () => {
	session("a");
	session("b", {}, "workflow-core:code-reviewer");
	session("b-copy", { messageId: "b" });
	session("compacted-copy", { compacted: true });
	session("unreviewed", {}, "Explore");
	session("opus", { model: "claude-opus-5-6" });
	session("high", { effort: "high" });
	session("triage", { command: "/triage" });
	session("early", { at: "2026-12-19T00:00:00Z" });
	const r = run();
	expect(r.stdout).toBe("2 of 120\n");
	expect(r.status).toBe(0);
});

it("names a transcript it could not read, counting the rest", () => {
	session("a");
	fs.mkdirSync(path.join(dir, "bad.jsonl"));
	const r = run();
	expect(r.stdout).toBe("1 of 120\n");
	expect(r.stderr).toContain("bad.jsonl");
});

it("exits 2 where no transcript directory reads, printing no count", () => {
	const r = run(path.join(dir, "absent"));
	expect(r.status).toBe(2);
	expect(r.stdout).toBe("");
});
