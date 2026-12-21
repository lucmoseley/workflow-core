// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { here, readLog, store } from "./lib/pick-next-output-testkit.ts";
import {
	installPickNextHarness,
	kit,
	run,
	stubBrokenRepo,
	stubRepo,
} from "./lib/pick-next-testkit.ts";
import { present } from "./lib/present-testkit.ts";
import { LOG_SUBPATH } from "./lib/warm-fraction-log.js";
import { cacheDir, readEntry } from "./lib/write-set-cache.js";

installPickNextHarness();

describe("the write-set cache", () => {
	it("counts every frontier issue as cold on a first run", async () => {
		const r = await here(
			{
				issues: [
					{ number: 1, body: "one" },
					{ number: 2, body: "two" },
				],
			},
			["--no-prewarm"],
		);
		expect(r.out).toMatch(
			/WRITE-SET CACHE .* 0 warm, 0 provisional, 2 to derive/,
		);
		expect(r.out).toMatch(/derive #1 #2/);
	});

	it("reads a stored entry back as warm, with its write-set and gist", async () => {
		store(1, "one");
		const r = await here({ issues: [{ number: 1, body: "one" }] });
		expect(r.out).toMatch(/1 warm, 0 provisional, 0 to derive/);
		expect(r.out).toMatch(/warm {2}#1 {2}1 path\(s\), M — what it does/);
	});

	it("re-derives an entry whose tracked path was renamed away", async () => {
		stubRepo(["scripts/new-name.js"]);
		store(1, "one", {
			writeSet: ["scripts/old-name.js"],
			trackedAtDerive: ["scripts/old-name.js"],
		});
		const r = await here({ issues: [{ number: 1, body: "one" }] }, [
			"--json",
			"--no-prewarm",
		]);
		expect(r.json().writeSetCache.cold[0].state).toBe("path-gone");
		expect(r.json().writeSetCache.cold[0].gonePaths).toEqual([
			"scripts/old-name.js",
		]);
	});

	it("says so when git could not list the tree, rather than hiding it", async () => {
		stubBrokenRepo();
		store(1, "one", {
			writeSet: ["scripts/a.js"],
			trackedAtDerive: ["scripts/a.js"],
		});
		const r = await here({ issues: [{ number: 1, body: "one" }] });
		expect(r.out).toMatch(/warm {2}#1.*unrevalidated/);
		const j = await here({ issues: [{ number: 1, body: "one" }] }, ["--json"]);
		expect(j.json().writeSetCache.warm[0].unrevalidated).toBe(true);
	});

	it("prunes the entry of an issue that is no longer open", async () => {
		store(1, "one");
		store(99, "closed since");
		const r = await here({ issues: [{ number: 1, body: "one" }] }, ["--json"]);
		expect(r.json().writeSetCache.pruned).toEqual([99]);
		expect(readEntry(present(kit.repoRoot), 99)).toBeNull();
		expect(readEntry(present(kit.repoRoot), 1)).not.toBeNull();
	});

	it("keeps the entry of an open issue the shortlist excluded", async () => {
		store(2, "claimed");
		await here(
			{
				issues: [
					{ number: 1, body: "one" },
					{ number: 2, body: "claimed", assignees: ["someone"] },
				],
				claims: { 2: "self" },
			},
			["--json"],
		);
		expect(readEntry(present(kit.repoRoot), 2)).not.toBeNull();
	});

	it("covers the whole frontier, not the --limit slice", async () => {
		const r = await here(
			{
				issues: [
					{ number: 1, body: "one" },
					{ number: 2, body: "two" },
				],
			},
			["--limit", "1", "--json", "--no-prewarm"],
		);
		expect(r.json().frontier).toHaveLength(2);
		expect(
			r.json().writeSetCache.cold.map((c: { number: number }) => c.number),
		).toEqual([1, 2]);
	});

	it("changes neither the order nor the shortlist", async () => {
		store(2, "two");
		const r = await here({
			issues: [
				{ number: 1, body: "one" },
				{ number: 2, body: "two" },
			],
		});
		expect(r.order()).toEqual([1, 2]);
		expect(r.out).toMatch(/TAKEABLE NOW: 2/);
	});

	it("skips the store entirely against another repository", async () => {
		store(1, "one");
		store(99, "gone");
		const r = await run({ issues: [{ number: 1, body: "one" }] }, ["--json"]);
		expect(r.json().writeSetCache.warm).toEqual([]);
		expect(r.json().writeSetCache.cold).toEqual([]);
		expect(readEntry(present(kit.repoRoot), 99)).not.toBeNull();
	});

	const derivedAt = (issue: number, at: string) => {
		const file = path.join(cacheDir(present(kit.repoRoot)), `${issue}.json`);
		const e = JSON.parse(fs.readFileSync(file, "utf8"));
		fs.writeFileSync(file, JSON.stringify({ ...e, derivedAt: at }));
	};

	it("records how many entries were put since the run before it (mantahostels#667)", async () => {
		const fx = {
			issues: [
				{ number: 1, body: "one" },
				{ number: 2, body: "two" },
			],
		};
		await here(fx);
		const first = readLog()[0];
		store(1, "one");
		derivedAt(1, new Date(Date.parse(first.at) + 1).toISOString());
		await here(fx);
		const lines = readLog();
		expect(lines).toHaveLength(2);
		expect(first.putsSinceLastRun).toBeNull();
		expect(lines[1].putsSinceLastRun).toBe(1);
	});

	const logFile = () => path.join(present(kit.repoRoot), LOG_SUBPATH);

	it("writes no line under --no-log", async () => {
		const r = await here({ issues: [{ number: 1, body: "one" }] }, [
			"--no-log",
		]);
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/WRITE-SET CACHE/);
		expect(fs.existsSync(logFile())).toBe(false);
	});

	it("writes no line for a run against another repository", async () => {
		const r = await run({ issues: [{ number: 1, body: "one" }] });
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/TAKEABLE NOW: 1/);
		expect(fs.existsSync(logFile())).toBe(false);
	});

	it("logs the whole frontier, not the --limit slice", async () => {
		const r = await here(
			{
				issues: [
					{ number: 1, body: "one" },
					{ number: 2, body: "two" },
				],
			},
			["--limit", "1", "--no-prewarm"],
		);
		expect(r.order()).toEqual([1]);
		expect(readLog()[0].frontier).toBe(2);
		expect(readLog()[0].cold).toBe(2);
	});

	it("leaves the exit code and the shortlist alone when the append fails", async () => {
		fs.mkdirSync(logFile(), { recursive: true });
		const fx = {
			issues: [
				{ number: 1, body: "one" },
				{ number: 2, body: "two" },
			],
		};
		const r = await here(fx);
		expect(r.status).toBe(0);
		expect(r.order()).toEqual([1, 2]);
		expect(r.out).toMatch(/TAKEABLE NOW: 2/);
		expect(r.out).toMatch(
			/This run went unrecorded for mantahostels#628's warm fraction/,
		);
		const j = await here(fx, ["--json"]);
		expect(j.status).toBe(0);
		expect(j.json().warmFractionLogged.ok).toBe(false);
		expect(j.json().frontier).toHaveLength(2);
	});

	it("says a failed append went unrecorded even with nothing to derive", async () => {
		fs.mkdirSync(logFile(), { recursive: true });
		const r = await here({
			issues: [{ number: 1, body: "one" }],
			deps: { 1: [{ number: 2, state: "open" }] },
		});
		expect(r.status).toBe(0);
		expect(r.out).not.toMatch(/WRITE-SET CACHE/);
		expect(r.out).toMatch(/This run went unrecorded/);
	});
});
