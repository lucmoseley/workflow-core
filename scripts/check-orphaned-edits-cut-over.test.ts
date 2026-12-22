// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { store } from "./lib/arbiter-testkit.ts";
import { setCutOver } from "./lib/git-fixture.ts";
import {
	dirty,
	fakeClaude,
	HOUR,
	landOnOrigin,
	orphanedEditsFixture,
	readFilings,
	run,
	sb,
} from "./lib/orphaned-edits-testkit.ts";
import { runInProcessAsync } from "./lib/run-in-process.js";

orphanedEditsFixture();

const SCRIPT = path.join(__dirname, "check-orphaned-edits.js");

describe("a cut-over main checkout's dirt", () => {
	beforeEach(() => {
		setCutOver(sb.repo, true);
	});
	const cutOver = (args: string[] = []) => run(args, false);

	it("is an orphan on the first run, whatever its age, naming its ledger's last writer", async () => {
		dirty("a.txt", 0);
		fs.mkdirSync(store.paths.writesDir(), { recursive: true });
		fs.writeFileSync(store.paths.ledger("gone-writer"), "a.txt\n");

		const r = await cutOver();

		expect(r.status).toBe(0);
		expect(r.out).toContain("ORPHANED-EDIT (1)");
		expect(r.out).toContain("in the cut-over main checkout at any age");
		expect(r.out).toContain("last known writer: session gone-writer");
		expect(readFilings()).toHaveLength(1);
	});

	it("is still owned by a live session's ledger", async () => {
		dirty("a.txt", 0);
		fakeClaude("bystander", "live-writer");
		fs.mkdirSync(store.paths.writesDir(), { recursive: true });
		fs.writeFileSync(store.paths.ledger("live-writer"), "a.txt\n");

		const r = await cutOver();

		expect(r.status).toBe(0);
		expect(r.out).toContain(
			"no orphaned edit in the cut-over main checkout at any age",
		);
	});

	it("files no edit origin/main holds byte for byte, which levelling clears (#5808)", async () => {
		landOnOrigin({ "a.txt": "landed\n" }, { "a.txt": "since changed\n" });
		dirty("a.txt", 0, "landed\n");

		const r = await cutOver();

		expect(r.out).toContain("on origin/main: yes, byte for byte");
		expect(r.out).toContain(
			"triage:  not filed: landed byte for byte on origin/main; clears at the next level",
		);
		expect(readFilings()).toEqual([]);
	});

	it("files no append-only edit whose every added line origin/main holds, which levelling clears (#7010)", async () => {
		landOnOrigin({ "a.txt": "seed\nrow-a\nrow-b\nrow-c\n" });
		dirty("a.txt", 0, "seed\nrow-b\n");

		const r = await cutOver();

		expect(r.out).toContain(
			"triage:  not filed: landed every line it appends on origin/main; clears at the next level",
		);
		expect(r.out).toContain("on origin/main: yes, every line it appends");
		expect(readFilings()).toEqual([]);
	});

	it("files a landed edit on a path origin/main has since put back, which levelling never clears (#5808)", async () => {
		landOnOrigin({ "a.txt": "landed\n" }, { "a.txt": "seed\n" });
		dirty("a.txt", 0, "landed\n");

		await cutOver();

		const [filing] = readFilings();
		expect(filing?.body).toContain("- On `origin/main`: yes, byte for byte");
	});

	it("files an edit origin/main never held, naming it unlanded (#5808)", async () => {
		landOnOrigin({ "a.txt": "landed\n" });
		dirty("a.txt", 0, "landed and more\n");

		await cutOver();

		const [filing] = readFilings();
		expect(filing?.body).toContain("- On `origin/main`: no");
		expect(filing?.body).toContain("git restore --source=HEAD");
	});

	it("waits 24 hours while main still tracks landing, not yet cut over", async () => {
		dirty("a.txt", 0);
		setCutOver(sb.repo, false);

		const data = JSON.parse((await cutOver(["--json"])).stdout);

		expect(data.mainCutOver).toBe(false);
		expect(data.orphanCount).toBe(0);
		expect(data.young).toBe(1);
	});

	describe("read from a session launched in a linked worktree (#4483)", () => {
		function launchedIn() {
			const wt = path.join(sb.repo, ".claude", "worktrees", "probe");
			fs.mkdirSync(path.dirname(wt), { recursive: true });
			spawnSync("git", ["worktree", "add", "-q", "--detach", wt], {
				cwd: sb.repo,
			});
			fs.writeFileSync(path.join(wt, "a.txt"), "worktree edit\n");
			return fs.realpathSync(wt);
		}
		const runFrom = async (tree: string, args: string[] = ["--json"]) => {
			const r = await runInProcessAsync(SCRIPT, [...args, "--write"], {
				env: {
					...process.env,
					GITHUB_ACTIONS: "",
					WFC_ORACLE_CACHE: "0",
					CLAUDE_PROJECT_DIR: tree,
				},
				cwd: tree,
			});
			expect(r.status).toBe(0);
			return { stdout: r.stdout, out: r.stdout + r.stderr };
		};

		it("judges the worktree's fresh dirt as that worktree's, filing nothing", async () => {
			const data = JSON.parse((await runFrom(launchedIn())).stdout);

			expect(data.orphanCount).toBe(0);
			expect(data.young).toBe(1);
			expect(readFilings()).toEqual([]);
		});

		it("judges the main checkout's dirt against the main checkout's store", async () => {
			const wt = launchedIn();
			dirty("c.txt", 0);
			fakeClaude("bystander", "live-writer");
			fs.mkdirSync(store.paths.writesDir(), { recursive: true });
			fs.writeFileSync(store.paths.ledger("live-writer"), "c.txt\n");

			const data = JSON.parse((await runFrom(wt)).stdout);

			expect(data.mainCutOver).toBe(true);
			expect(data.orphanCount).toBe(0);
			expect(readFilings()).toEqual([]);
		});

		it("still files the main checkout's unowned dirt, by its main-checkout path", async () => {
			const wt = launchedIn();
			dirty("c.txt", 0);

			const { out } = await runFrom(wt, []);

			expect(out).toContain("ORPHANED-EDIT (1)");
			const filings = readFilings();
			expect(filings).toHaveLength(1);
			expect(filings[0].body).toContain("c.txt");
			expect(filings[0].body).not.toContain(".claude/worktrees/probe");
		});

		it("files the worktree's aged dirt under the worktree's name", async () => {
			const wt = launchedIn();
			const at = new Date(Date.now() - 30 * HOUR);
			fs.utimesSync(path.join(wt, "a.txt"), at, at);

			const { out } = await runFrom(wt, []);

			expect(out).toContain(".claude/worktrees/probe: a.txt");
			expect(readFilings()).toHaveLength(1);
		});
	});

	it("leaves a linked worktree's dirt to the 24-hour test", async () => {
		const wt = path.join(sb.repo, ".claude", "worktrees", "w2");
		fs.mkdirSync(path.dirname(wt), { recursive: true });
		spawnSync("git", ["worktree", "add", "-q", "--detach", wt], {
			cwd: sb.repo,
		});
		fs.writeFileSync(path.join(wt, "a.txt"), "worktree edit\n");

		const data = JSON.parse((await cutOver(["--json"])).stdout);

		expect(data.mainCutOver).toBe(true);
		expect(data.orphanCount).toBe(0);
		expect(data.young).toBe(1);
	});
});
