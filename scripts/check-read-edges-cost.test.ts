// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { inProcess } from "./lib/check-in-process-testkit.ts";
import { gitIn, writeIn } from "./lib/repo-tree-testkit.ts";

const SCRIPT = path.join(import.meta.dirname, "check-read-edges-cost.mts");
const EDGES = ["docs", "test-read-edges.json"].join("/");
const DOC = ["docs", "thing.md"].join("/");

let host: string;
beforeEach(() => {
	host = fs.mkdtempSync(path.join(os.tmpdir(), "read-edges-cost-check-"));
	gitIn(host, "init", "-q");
	writeIn(host, DOC, "a tracked document\n");
	writeIn(host, "scripts/reader.test.ts", `process.cwd(); read("${DOC}");`);
});
afterEach(() => fs.rmSync(host, { recursive: true, force: true }));

const run = () => inProcess(SCRIPT, ["--json"], host);
const envelope = (r: { stdout: string }) => JSON.parse(r.stdout);

describe("check-read-edges-cost (#7929)", () => {
	it("skips a repo that renders no read edges", async () => {
		gitIn(host, "add", "-A");
		const r = await run();
		expect(r.exit).toBe(0);
		expect(envelope(r).outcome).toBe("SKIP");
		expect(r.stdout).toContain("this repo renders no read edges");
	});

	it("passes a cold render under the threshold, naming its ratio, and leaves the shared derive cache unwritten", async () => {
		writeIn(host, EDGES, "{}\n");
		gitIn(host, "add", "-A");
		const r = await run();
		expect(r.exit).toBe(0);
		expect(envelope(r).outcome).toBe("OK");
		expect(r.stdout).toMatch(/a cold render's lexed\/read \d+\.\d\d/);
		expect(
			fs.existsSync(path.join(host, ".git", "workflow-core", "read-edges")),
		).toBe(false);
	});
});
