// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	type Fixture,
	installPickNextHarness,
	kit,
	restCalls,
	run,
} from "./lib/pick-next-testkit.ts";
import { present } from "./lib/present-testkit.ts";
import { read as readSelectionMarker } from "./lib/selection-marker.js";

installPickNextHarness();

describe("--dump-bodies", () => {
	const dumpDir = () => path.join(kit.dir, "bodies");

	it("writes one file per open issue and issues no extra call for any of it", async () => {
		const r = await run(
			{
				issues: [
					{ number: 1, title: "first", body: "body one" },
					{ number: 2, title: "second", body: "body two" },
				],
			},
			["--dump-bodies", dumpDir()],
		);
		expect(r.status).toBe(0);
		expect(fs.readFileSync(path.join(dumpDir(), "1.md"), "utf8")).toContain(
			"body one",
		);
		expect(fs.readFileSync(path.join(dumpDir(), "2.md"), "utf8")).toContain(
			"body two",
		);
		for (const call of restCalls(r.calls()))
			expect(call).not.toMatch(/\bissue\b/);
		expect(r.calls().filter((c) => /issues\?state=open/.test(c))).toHaveLength(
			1,
		);
	});

	it("dumps no pull request, matching the shortlist's own candidate set", async () => {
		await run(
			{
				issues: [
					{ number: 1, body: "an issue" },
					{ number: 2, body: "a PR", pull_request: {} },
				],
			},
			["--dump-bodies", dumpDir()],
		);
		expect(fs.existsSync(path.join(dumpDir(), "1.md"))).toBe(true);
		expect(fs.existsSync(path.join(dumpDir(), "2.md"))).toBe(false);
	});

	it("dumps every open issue, not only the shortlisted ones", async () => {
		await run(
			{
				issues: [
					{ number: 1, body: "takeable" },
					{ number: 2, body: "claimed", assignees: ["someone"] },
				],
				claims: { 2: "self" },
			},
			["--dump-bodies", dumpDir()],
		);
		expect(fs.existsSync(path.join(dumpDir(), "2.md"))).toBe(true);
	});

	it("says where the bodies landed, in both output modes", async () => {
		const text = await run({ issues: [{ number: 1 }] }, [
			"--dump-bodies",
			dumpDir(),
		]);
		expect(text.out).toContain(dumpDir());
		const json = await run({ issues: [{ number: 1 }] }, [
			"--dump-bodies",
			dumpDir(),
			"--json",
		]);
		expect(json.json().bodiesDumped).toEqual({
			dir: dumpDir(),
			count: 1,
			error: null,
		});
	});

	it("reports an undumpable directory without failing the shortlist", async () => {
		const blocked = path.join(kit.dir, "notadir");
		fs.writeFileSync(blocked, "");
		const r = await run({ issues: [{ number: 1 }] }, [
			"--dump-bodies",
			path.join(blocked, "under-a-file"),
		]);
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/could not dump/i);
		expect(r.out).toMatch(/TAKEABLE NOW: 1/);
	});

	it("dumps nothing when the flag is absent", async () => {
		const r = await run({ issues: [{ number: 1 }] }, ["--json"]);
		expect(r.json().bodiesDumped).toBeNull();
	});
});

describe("the selection marker that arms guard-selection-sum.js (mantahostels#844)", () => {
	const here = (fx: Fixture, args: string[] = []) =>
		run(fx, args, { ownRepo: true });

	const marker = () =>
		readSelectionMarker(present(kit.repoRoot), kit.oracleSelfId);

	it("records the frontier a real run measured", async () => {
		const r = await here({
			issues: [
				{ number: 1, body: "one" },
				{ number: 2, body: "two" },
			],
		});
		expect(r.status).toBe(0);
		expect(marker()?.frontier).toBe(2);
	});

	it("records the whole frontier, not the --limit slice", async () => {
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
		expect(marker()?.frontier).toBe(3);
	});

	it("records the admission slot count the run measured (mantahostels#1321)", async () => {
		const r = await here({ issues: [{ number: 1, body: "one" }] });
		expect(r.status).toBe(0);
		const printed = r.out.match(/free slots\s+(\d+)/);
		expect(
			printed,
			"the run must print a slot count to compare against",
		).not.toBeNull();
		expect(marker()?.slots).toBe(Number(present(printed)[1]));
	});

	it("mints nothing under --no-log", async () => {
		const r = await here({ issues: [{ number: 1, body: "one" }] }, [
			"--no-log",
		]);
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/TAKEABLE NOW: 1/);
		expect(marker()).toBeNull();
	});
});
