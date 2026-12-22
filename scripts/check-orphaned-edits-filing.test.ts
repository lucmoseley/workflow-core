// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { AS_ROOT } from "./lib/as-root-testkit.ts";
import {
	dirty,
	fakeFiler,
	landOnOrigin,
	orphanedEditsFixture,
	readFilings,
	run,
	sb,
} from "./lib/orphaned-edits-testkit.ts";
import { buildSimilarRefusal } from "./lib/similar-titles.js";

orphanedEditsFixture();

describe("check-orphaned-edits", () => {
	describe("filing", () => {
		it("files one takes:triage issue per path and blob, and nothing on a second run", async () => {
			dirty("a.txt", 30);

			await run();
			await run();

			const calls = readFilings();
			expect(calls).toHaveLength(1);
			const { argv, body } = calls[0];
			expect(argv).toContain("takes:triage");
			expect(argv).toContain("--standalone");
			expect(argv.join(" ")).toContain("Orphaned edit: a.txt");
			expect(body).toContain("git diff HEAD -- a.txt");
			expect((await run()).out).toContain(
				"triage:  already filed: https://github.com/o/r/issues/7",
			);
		});

		it("files an append-only edit origin/main holds before the cutover, naming how it holds it (#7010)", async () => {
			landOnOrigin({ "a.txt": "seed\nrow-a\nrow-b\n" });
			dirty("a.txt", 30, "seed\nrow-b\n");

			const r = await run();

			expect(r.out).toContain("on origin/main: yes, every line it appends");
			expect(readFilings()).toHaveLength(1);
		});

		it("files again when the same path holds a different blob", async () => {
			dirty("a.txt", 30, "first\n");
			await run();
			dirty("a.txt", 30, "second\n");
			await run();

			expect(readFilings()).toHaveLength(2);
		});

		it("files each orphaned path on its own", async () => {
			dirty("a.txt", 30);
			dirty("docs/b.md", 30);
			await run();

			expect(readFilings()).toHaveLength(2);
		});

		it("names the titles file-issue.js lists as distinct, and files", async () => {
			dirty("a.txt", 30);
			fakeFiler(0, buildSimilarRefusal([3], [3, 4]));
			await run();

			const calls = readFilings();
			expect(calls).toHaveLength(2);
			expect(calls[1].argv.slice(-2)).toEqual(["--distinct-from", "3,4"]);
			expect((await run()).out).toContain("already filed");
		});

		it("retries a filing that failed, rather than recording it", async () => {
			dirty("a.txt", 30);
			fakeFiler(1);
			expect((await run()).out).toContain(
				"filing failed, retried next run: gh: offline",
			);
			fakeFiler(0);
			await run();

			expect(readFilings()).toHaveLength(2);
			expect((await run()).out).toContain("already filed");
		});
	});

	it("files at most two a run and the rest at the next, saying so", async () => {
		dirty("a.txt", 30);
		dirty("docs/b.md", 30);
		dirty("c.txt", 30);

		expect((await run()).out).toContain("this run's filing cap is spent");
		expect(readFilings()).toHaveLength(2);
		await run();
		expect(readFilings()).toHaveLength(3);
	});

	it("starts no filing its ceiling would carry past the hook's timeout, filing it next run (#4542)", async () => {
		dirty("a.txt", 30);

		expect(
			(await run([], false, { WFC_ORPHAN_HOOK_TIMEOUT_MS: "21000" })).out,
		).toContain("not filed yet: this run's time is spent");
		expect(readFilings()).toEqual([]);

		await run();
		expect(readFilings()).toHaveLength(1);
	});

	it("leaves an interrupted filing alone rather than filing it again", async () => {
		dirty("a.txt", 30);
		await run();
		const dir = path.join(sb.repo, ".git", "orphaned-edits-filed");
		for (const f of fs.readdirSync(dir))
			fs.writeFileSync(path.join(dir, f), "");

		expect((await run()).out).toContain("filing in progress or interrupted");
		expect(readFilings()).toHaveLength(1);
	});

	it("never retries a filing whose filer died before it could say", async () => {
		dirty("a.txt", 30);
		const bin = path.join(sb.dir, "bin", "dying-filer.js");
		fs.writeFileSync(bin, 'process.kill(process.pid, "SIGKILL");\n');
		vi.stubEnv("WFC_ORPHAN_FILER", bin);
		expect((await run()).out).toContain("filing interrupted, not retried");
		const dir = path.join(sb.repo, ".git", "orphaned-edits-filed");
		const markers = fs.readdirSync(dir);
		expect(markers).toHaveLength(1);
		expect(
			JSON.parse(fs.readFileSync(path.join(dir, String(markers[0])), "utf8")),
		).toMatchObject({ path: "a.txt", ref: null });

		fakeFiler();
		expect((await run()).out).toContain("filing in progress or interrupted");
		expect(readFilings()).toEqual([]);
	});

	it("names only the last stderr line of a failed filing, on its one triage line", async () => {
		dirty("a.txt", 30);
		const bin = path.join(sb.dir, "bin", "wordy-filer.js");
		fs.writeFileSync(
			bin,
			'console.error("warning: slow\\ngh: offline"); process.exit(1);\n',
		);
		vi.stubEnv("WFC_ORPHAN_FILER", bin);
		const { out, status } = await run();
		expect(out).toContain("filing failed, retried next run: gh: offline");
		expect(out).not.toContain("warning: slow");
		expect(status).toBe(0);
	});

	it("never retries a filing whose filer exited 0 naming no issue, where a Filed line records its URL", async () => {
		dirty("a.txt", 30);
		const bin = path.join(sb.dir, "bin", "mute-filer.js");
		fs.writeFileSync(bin, 'console.log("#7 is unassigned.");\n');
		vi.stubEnv("WFC_ORPHAN_FILER", bin);
		const r = await run();
		expect(r.out).toContain(
			"filing interrupted, not retried — search the tracker: file-issue.js exited 0 but printed no Filed #<n> line",
		);
		expect(r.status).toBe(0);
	});

	it("reads a marker's `#N is unassigned.` ref as #N, where a URL ref reads as itself (#6283)", async () => {
		dirty("a.txt", 30);
		await run();
		const dir = path.join(sb.repo, ".git", "orphaned-edits-filed");
		for (const f of fs.readdirSync(dir)) {
			const file = path.join(dir, f);
			const m = JSON.parse(fs.readFileSync(file, "utf8"));
			fs.writeFileSync(
				file,
				JSON.stringify({ ...m, ref: "#7 is unassigned." }),
			);
		}
		const r = await run();
		expect(r.out).toContain("triage:  already filed: #7\n");
		expect(r.status).toBe(0);
	});

	it("sweeps a marker aside whose writer is dead, with no orphan to file, where a live writer's stays", async () => {
		const dir = path.join(sb.repo, ".git", "orphaned-edits-filed");
		fs.mkdirSync(dir, { recursive: true });
		const dead = path.join(dir, ".0123abcd.json.99999999.0a1b2c3d.tmp");
		const live = path.join(dir, `.0123abcd.json.${process.pid}.0a1b2c3d.tmp`);
		fs.writeFileSync(dead, "{}");
		fs.writeFileSync(live, "{}");

		const r = await run();

		expect(r.status).toBe(0);
		expect(fs.existsSync(dead)).toBe(false);
		expect(fs.existsSync(live)).toBe(true);
	});

	it.skipIf(AS_ROOT)(
		"reports a dead writer's aside it cannot remove, as an UNSWEPT-ASIDE line and as --json's asideSweep",
		async () => {
			const dir = path.join(sb.repo, ".git", "orphaned-edits-filed");
			fs.mkdirSync(dir, { recursive: true });
			const dead = path.join(dir, ".0123abcd.json.99999999.0a1b2c3d.tmp");
			fs.writeFileSync(dead, "{}");
			fs.chmodSync(dir, 0o555);
			try {
				const r = await run();
				expect(r.status).toBe(0);
				expect(r.out).toContain("UNSWEPT-ASIDE");
				expect(r.out).toContain(dead);
				expect(JSON.parse((await run(["--json"])).stdout).asideSweep).toEqual({
					kind: "swept",
					stuck: [dead],
				});
			} finally {
				fs.chmodSync(dir, 0o755);
			}
		},
	);

	it.skipIf(AS_ROOT)(
		"prints an UNSWEPT-ASIDE line naming a filed-markers directory it cannot read",
		async () => {
			const dir = path.join(sb.repo, ".git", "orphaned-edits-filed");
			fs.mkdirSync(dir, { recursive: true });
			fs.chmodSync(dir, 0o333);
			try {
				const r = await run();
				expect(r.status).toBe(0);
				expect(r.out).toContain(
					`UNSWEPT-ASIDE — ${dir}: this run could not read`,
				);
				expect(r.out).toContain("restore its read permission");
			} finally {
				fs.chmodSync(dir, 0o755);
			}
		},
	);
});
