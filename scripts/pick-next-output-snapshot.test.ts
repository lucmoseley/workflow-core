// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	type Fixture,
	installPickNextHarness,
	kit,
	run,
} from "./lib/pick-next-testkit.ts";

installPickNextHarness();

describe("the full-JSON snapshot every run leaves on disk", () => {
	const here = (fx: Fixture, args: string[] = []) =>
		run(fx, args, { ownRepo: true });
	const snapshotPath = () =>
		path.join(
			String(kit.repoRoot),
			".claude",
			"tmp",
			"markers",
			".pick-next",
			"last-run.json",
		);
	const readSnapshot = () =>
		JSON.parse(fs.readFileSync(snapshotPath(), "utf8"));

	it("writes the report on a plain text run, which asked for no JSON at all", async () => {
		const r = await here({ issues: [{ number: 1, body: "one" }] });
		expect(r.status).toBe(0);
		expect(readSnapshot().openIssues).toBe(1);
	});

	it("reads the kit's empty queue without a warning (#5966)", async () => {
		const r = await here({ issues: [{ number: 1, body: "one" }] });
		expect(r.out).not.toMatch(/could not read the queue refs/);
	});

	it("names the file it wrote, at the end where a tail still sees it", async () => {
		const r = await here({ issues: [{ number: 1, body: "one" }] });
		expect(r.out).toMatch(/FULL JSON OF THIS RUN: .*last-run\.json/);
		const lines = r.out.trimEnd().split("\n");
		expect(lines.at(-3)).toMatch(/FULL JSON OF THIS RUN/);
		expect(lines.at(-1)).toMatch(/Check its generatedAt and repo/);
		expect(lines.slice(0, -3).join("\n")).toMatch(/Advisory only/);
	});

	it("records which repo and which flags produced it", async () => {
		const r = await here({ issues: [{ number: 1, body: "one" }] }, [
			"--no-log",
			"--limit",
			"1",
		]);
		expect(r.status).toBe(0);
		expect(readSnapshot().argv).toEqual(["--no-log", "--limit", "1"]);
		expect(typeof readSnapshot().repo).toBe("string");
		expect(readSnapshot().repo).toBeTruthy();
	});

	it("carries the whole frontier, not the --limit slice", async () => {
		const r = await here(
			{
				issues: [
					{ number: 1, body: "one" },
					{ number: 2, body: "two" },
					{ number: 3, body: "three" },
				],
			},
			["--limit", "1"],
		);
		expect(r.status).toBe(0);
		expect(readSnapshot().frontier).toHaveLength(3);
		expect(readSnapshot().frontierCount).toBe(3);
		expect(readSnapshot().summary.shown).toBe(1);
	});

	it("writes the same report --json prints, so re-running buys nothing", async () => {
		const r = await here({ issues: [{ number: 1, body: "one" }] }, ["--json"]);
		expect(r.status).toBe(0);
		const printed = r.json();
		const written = readSnapshot();
		delete printed.generatedAt;
		delete written.generatedAt;
		expect(written).toEqual(printed);
	});

	it("reports a write it could not make, and still answers", async () => {
		fs.mkdirSync(String(kit.repoRoot), { recursive: true });
		fs.mkdirSync(path.join(String(kit.repoRoot), ".claude", "tmp", "markers"), {
			recursive: true,
		});
		fs.writeFileSync(
			path.join(
				String(kit.repoRoot),
				".claude",
				"tmp",
				"markers",
				".pick-next",
			),
			"not a dir",
		);
		const r = await here({ issues: [{ number: 1, body: "one" }] });
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/TAKEABLE NOW: 1/);
		expect(r.out).toMatch(/FULL JSON NOT WRITTEN — /);
	});
});
