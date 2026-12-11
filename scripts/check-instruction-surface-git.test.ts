// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	BASELINE,
	buildBaseline,
	dir,
	git,
	gitRepoFixture,
	run,
	SCRIPT,
	settings,
	skill,
	startFrom,
	surfaceDirFixture,
	write,
	writeBaseline,
} from "./lib/check-instruction-surface-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

surfaceDirFixture();

describe("reading git rather than the working tree", () => {
	const { baselinedRepo } = gitRepoFixture();

	it("counts the core's self-plugin and settings hooks at HEAD, not its working tree (#2442, #2572)", () => {
		const asCore = (...args: string[]) => {
			const r = runInProcess(SCRIPT, ["--root", dir, ...args], {
				env: { ...process.env, GITHUB_ACTIONS: "", WFC_SCRIPT_ROOT: dir },
			});
			return `${r.stdout}${r.stderr}`;
		};
		write("self-plugin/hooks/hooks.json", settings({ PreToolUse: 2, Stop: 1 }));
		write(".claude/settings.json", settings({ PreToolUse: 5 }));
		git("add", "-A");
		git("commit", "-q", "-m", "self-plugin");
		write(BASELINE, JSON.stringify(buildBaseline(), null, "\t"));
		asCore("--rebaseline", "--no-claim");
		write("self-plugin/hooks/hooks.json", settings({ PreToolUse: 3, Stop: 1 }));
		expect(asCore()).not.toMatch(/HOOK-COUNT/);
		git("commit", "-q", "-am", "a fourth hook");
		expect(asCore()).toMatch(
			/HOOK-COUNT\s+9 hook entries in self-plugin\/hooks\/hooks\.json and \.claude\/settings\.json against the census's 8/,
		);
	});

	it("ignores an uncommitted edit to a guard", () => {
		startFrom(baselinedRepo);
		write("scripts/guard-two.sh", "#!/bin/sh\necho reworded but unsaved\n");
		expect(run().out).not.toMatch(/GUARD-CHANGED/);
	});

	it("sees the same edit once it is committed", () => {
		startFrom(baselinedRepo);
		write("scripts/guard-two.sh", "#!/bin/sh\necho reworded\n");
		git("add", "-A");
		git("commit", "-q", "-m", "reword");
		expect(run().out).toMatch(/GUARD-CHANGED/);
	});

	it("--at anchors against the tree the measurement was taken on", () => {
		const measuredAt = git("rev-parse", "HEAD").trim();
		write("scripts/guard-two.sh", "#!/bin/sh\necho reworded\n");
		git("add", "-A");
		git("commit", "-q", "-m", "reword");
		write(BASELINE, JSON.stringify(buildBaseline(), null, "\t"));
		run("--rebaseline", "--no-claim", "--at", measuredAt);
		expect(run().out).toMatch(/GUARD-CHANGED/);
	});

	it("ignores an uncommitted hook entry, in the counts and the command texts (#1879)", () => {
		startFrom(baselinedRepo);
		write(".claude/settings.json", settings({ PreToolUse: 3, Stop: 1 }));
		const out = run().out;
		expect(out).not.toMatch(/HOOK-COUNT/);
		expect(out).not.toMatch(/HOOK-COMMAND/);
	});

	it("--at counts the hook entries at the tree named, not the working tree (#1879)", () => {
		startFrom(baselinedRepo);
		const measuredAt = git("rev-parse", "HEAD").trim();
		write(".claude/settings.json", settings({ PreToolUse: 3, Stop: 1 }));
		git("add", "-A");
		git("commit", "-q", "-m", "hook");
		const r = run(
			"--rebaseline",
			"--no-claim",
			"--only",
			"hooks",
			"--at",
			measuredAt,
		);
		expect(r.status).toBe(0);
		expect(run().out).toMatch(/HOOK-COUNT/);
	});

	it.each(["hooks", "skills"])(
		"refuses a --only %s --at git cannot resolve, before reading anything (#1977, #2052)",
		(key) => {
			startFrom(baselinedRepo);
			const r = run(
				"--rebaseline",
				"--no-claim",
				"--only",
				key,
				"--at",
				"nosuchrev",
			);
			expect(r.status).toBe(2);
			expect(r.out).toMatch(/--at nosuchrev names no commit/);
			expect(r.out).not.toMatch(/unhandled error/);
		},
	);

	it("refuses a settings file git has not been told about, rather than reading it from disk (#2052)", () => {
		startFrom(baselinedRepo);
		git("rm", "-q", "--cached", ".claude/settings.json");
		git("commit", "-q", "-m", "untrack settings");
		const r = run();
		expect(r.status).toBe(2);
		expect(r.out).toMatch(/no \.claude\/settings\.json at HEAD/);
	});

	it("ignores an uncommitted skill directory, in the check and a re-anchor (#1977)", () => {
		startFrom(baselinedRepo);
		skill("gamma");
		expect(run().out).not.toMatch(/SKILL-COUNT/);
		run("--rebaseline", "--no-claim", "--only", "skills");
		git("add", "-A");
		git("commit", "-q", "-m", "skill");
		expect(run().out).toMatch(/SKILL-COUNT/);
	});

	it("--at counts the skill directories at the tree named, not the working tree (#1977)", () => {
		startFrom(baselinedRepo);
		const measuredAt = git("rev-parse", "HEAD").trim();
		skill("gamma");
		git("add", "-A");
		git("commit", "-q", "-m", "skill");
		const r = run(
			"--rebaseline",
			"--no-claim",
			"--only",
			"skills",
			"--at",
			measuredAt,
		);
		expect(r.status).toBe(0);
		expect(run().out).toMatch(/SKILL-COUNT/);
	});

	it("counts no committed directory that holds no SKILL.md (#1977)", () => {
		startFrom(baselinedRepo);
		write(".claude/skills/gamma/notes.md", "not a skill\n");
		git("add", "-A");
		git("commit", "-q", "-m", "stray dir");
		expect(run().out).not.toMatch(/SKILL-COUNT/);
	});

	it("counts at a root below the repository's top (#1977)", () => {
		startFrom(baselinedRepo);
		const sub = path.join(dir, "sub");
		fs.mkdirSync(sub);
		for (const name of fs.readdirSync(dir))
			if (name !== "sub" && name !== ".git")
				fs.renameSync(path.join(dir, name), path.join(sub, name));
		git("add", "-A");
		git("commit", "-q", "-m", "move under sub");
		const r = runInProcess(SCRIPT, ["--root", sub, "--json"], {
			env: { ...process.env, GITHUB_ACTIONS: "" },
		});
		expect(JSON.parse(r.stdout).skills.live).toMatchObject({
			own: 2,
			disabled: 1,
		});
	});

	const betaVendored = { distinct: 2, own: 1, vendored: 1, disabled: 1 };

	it("follows a committed vendored link to its committed SKILL.md (#1977)", () => {
		fs.mkdirSync(path.join(dir, ".agents/skills"), { recursive: true });
		fs.renameSync(
			path.join(dir, ".claude/skills/beta"),
			path.join(dir, ".agents/skills/beta"),
		);
		fs.symlinkSync(
			"../../.agents/skills/beta",
			path.join(dir, ".claude/skills/beta"),
		);
		git("add", "-A");
		git("commit", "-q", "-m", "vendor beta");
		writeBaseline();
		write(".agents/skills/beta/SKILL.md", "---\nname: beta\n---\n");
		expect(run("--json").json().skills.live).toEqual(betaVendored);
	});

	it("reads a committed SKILL.md link from its committed target, as the disk route does (#2369)", () => {
		fs.mkdirSync(path.join(dir, "shared"));
		fs.renameSync(
			path.join(dir, ".claude/skills/beta/SKILL.md"),
			path.join(dir, "shared/beta.md"),
		);
		fs.symlinkSync(
			"../../../shared/beta.md",
			path.join(dir, ".claude/skills/beta/SKILL.md"),
		);
		git("add", "-A");
		git("commit", "-q", "-m", "link beta's SKILL.md");
		writeBaseline();
		const counts = { distinct: 2, own: 2, vendored: 0, disabled: 1 };
		expect(run("--json").json().skills.live).toEqual(counts);
		fs.rmSync(path.join(dir, ".git"), { recursive: true });
		expect(run("--json").json().skills.live).toEqual(counts);
	});

	it.each([
		[
			"a relative",
			(outside: string) =>
				path.relative(
					path.join(dir, ".claude/skills"),
					path.join(outside, "beta"),
				),
		],
		["an absolute", (outside: string) => path.join(outside, "beta")],
	])(
		"reads %s vendored link leaving the repo from disk, as the disk route does (#2369)",
		(_, target) => {
			const outside = fs.mkdtempSync(path.join(os.tmpdir(), "instr-outside-"));
			try {
				fs.renameSync(
					path.join(dir, ".claude/skills/beta"),
					path.join(outside, "beta"),
				);
				fs.symlinkSync(target(outside), path.join(dir, ".claude/skills/beta"));
				git("add", "-A");
				git("commit", "-q", "-m", "vendor beta from outside");
				writeBaseline();
				expect(run("--json").json().skills.live).toEqual(betaVendored);
				fs.rmSync(path.join(dir, ".git"), { recursive: true });
				expect(run("--json").json().skills.live).toEqual(betaVendored);
			} finally {
				fs.rmSync(outside, { recursive: true, force: true });
			}
		},
	);

	it("follows a vendored link whose target is itself a link (#2369)", () => {
		fs.mkdirSync(path.join(dir, ".agents/skills"), { recursive: true });
		fs.renameSync(
			path.join(dir, ".claude/skills/beta"),
			path.join(dir, ".agents/skills/beta-v1"),
		);
		fs.symlinkSync("beta-v1", path.join(dir, ".agents/skills/beta"));
		fs.symlinkSync(
			"../../.agents/skills/beta",
			path.join(dir, ".claude/skills/beta"),
		);
		git("add", "-A");
		git("commit", "-q", "-m", "vendor beta through a second link");
		writeBaseline();
		expect(run("--json").json().skills.live).toEqual(betaVendored);
	});
});
