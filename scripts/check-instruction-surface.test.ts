// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	BASELINE,
	dir,
	run,
	SCRIPT,
	settings,
	skill,
	startFrom,
	surfaceDirFixture,
	treeWith,
	write,
	writeBaseline,
	writeBaselineIn,
} from "./lib/check-instruction-surface-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

const baselinedTree = treeWith((at) => writeBaselineIn(at));

surfaceDirFixture();

describe("a tree that still matches its baseline", () => {
	it("is OK, and says what it counted", () => {
		startFrom(baselinedTree);
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/OK/);
		expect(r.out).toMatch(/3 hook entries/);
	});
});

describe("the mechanical counts", () => {
	it("warns HOOK-COUNT when a hook entry appears, naming the event, and exits 0", () => {
		startFrom(baselinedTree);
		write(".claude/settings.json", settings({ PreToolUse: 3, Stop: 1 }));
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/WARN/);
		expect(r.out).toMatch(/HOOK-COUNT/);
		expect(r.out).toMatch(/PreToolUse/);
	});

	it("names the census edition the baseline was measured for, not a fixed one (#1604)", () => {
		writeBaseline({
			measuredAt: {
				date: "2026-10-15",
				document: "docs/research/edition-2.md",
			},
		});
		write(".claude/settings.json", settings({ PreToolUse: 3, Stop: 1 }));
		expect(run().out).toMatch(
			/against docs\/research\/edition-2\.md as anchored/,
		);
	});

	it("says so where the baseline names no census edition", () => {
		startFrom(baselinedTree);
		write(".claude/settings.json", settings({ PreToolUse: 3, Stop: 1 }));
		expect(run().out).toMatch(
			/against the instruction-surface census as anchored/,
		);
	});

	describe("hook command text (mantahostels#1923)", () => {
		it("stays quiet when no hook command's text has moved", () => {
			startFrom(baselinedTree);
			write(".claude/settings.json", settings({ PreToolUse: 2, Stop: 1 }));
			expect(run().out).not.toMatch(/HOOK-COMMAND\b/);
		});

		it("warns, on tag and subject together, when a hook command's text changes at an unchanged count, quoting the new text and raising no other tag — mantahostels#1899 (a --detach flag added to a live hook command)", () => {
			startFrom(baselinedTree);
			write(
				".claude/settings.json",
				settings({ PreToolUse: 2, Stop: 1 }).replace(
					'"command": "scripts/h0.sh"',
					'"command": "scripts/h0.sh --detach"',
				),
			);
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).toMatch(
				/HOOK-COMMAND\s+PreToolUse scripts\/h0\.sh's live hook command has changed.*--detach/,
			);
			expect(r.out).not.toMatch(/HOOK-COMMAND-GONE/);
			expect(r.out).not.toMatch(/HOOK-COUNT/);
		});

		it("warns HOOK-COMMAND-GONE when a hook command's script disappears entirely, naming the event and script", () => {
			startFrom(baselinedTree);
			write(".claude/settings.json", settings({ PreToolUse: 1, Stop: 1 }));
			const r = run();
			expect(r.out).toMatch(/HOOK-COMMAND-GONE\s+PreToolUse scripts\/h1\.sh/);
			expect(r.out).not.toMatch(/moved from/);
		});

		it("reports a hook that moved event honestly, not as gone", () => {
			startFrom(baselinedTree);
			write(
				".claude/settings.json",
				JSON.stringify(
					{
						hooks: {
							PreToolUse: [
								{
									matcher: "Bash",
									hooks: [{ type: "command", command: "scripts/h1.sh" }],
								},
							],
							Stop: [
								{
									matcher: "Bash",
									hooks: [{ type: "command", command: "scripts/h0.sh" }],
								},
							],
						},
					},
					null,
					"\t",
				),
			);
			const r = run();
			expect(r.out).toMatch(
				/HOOK-COMMAND-GONE\s+scripts\/h0\.sh moved from PreToolUse to Stop/,
			);
		});

		it("warns HOOK-COMMAND-NEW for a live command with no baseline row, naming the event and script, a .mts one included (mantahostels#2648, #6227)", () => {
			startFrom(baselinedTree);
			write(
				".claude/settings.json",
				JSON.stringify(
					{
						hooks: {
							PreToolUse: [
								{
									matcher: "Bash",
									hooks: [
										{ type: "command", command: "scripts/h0.sh" },
										{ type: "command", command: "scripts/newcomer.sh" },
										{ type: "command", command: "node scripts/later.mts" },
									],
								},
							],
							Stop: [
								{
									matcher: "Bash",
									hooks: [{ type: "command", command: "scripts/h0.sh" }],
								},
							],
						},
					},
					null,
					"\t",
				),
			);
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).toMatch(
				/HOOK-COMMAND-NEW\s+PreToolUse scripts\/newcomer\.sh runs as a hook command with no row/,
			);
			expect(r.out).toMatch(
				/HOOK-COMMAND-NEW\s+PreToolUse scripts\/later\.mts runs as a hook command with no row/,
			);
			expect(r.out).not.toMatch(/HOOK-COMMAND-COUNT/);
		});

		it("stays quiet on HOOK-COMMAND-NEW where the key is only a moved event", () => {
			startFrom(baselinedTree);
			write(
				".claude/settings.json",
				JSON.stringify(
					{
						hooks: {
							PreToolUse: [
								{
									matcher: "Bash",
									hooks: [{ type: "command", command: "scripts/h0.sh" }],
								},
							],
							Stop: [
								{
									matcher: "Bash",
									hooks: [{ type: "command", command: "scripts/h0.sh" }],
								},
							],
							SessionStart: [
								{
									matcher: "startup",
									hooks: [{ type: "command", command: "scripts/h1.sh" }],
								},
							],
						},
					},
					null,
					"\t",
				),
			);
			const r = run();
			expect(r.out).toMatch(
				/HOOK-COMMAND-GONE\s+scripts\/h1\.sh moved from PreToolUse to SessionStart/,
			);
			expect(r.out).not.toMatch(/HOOK-COMMAND-NEW/);
		});

		it("reports a second wiring of an already-anchored script as new", () => {
			startFrom(baselinedTree);
			write(
				".claude/settings.json",
				JSON.stringify(
					{
						hooks: {
							PreToolUse: [
								{
									matcher: "Bash",
									hooks: [
										{ type: "command", command: "scripts/h0.sh" },
										{ type: "command", command: "scripts/h1.sh" },
									],
								},
							],
							Stop: [
								{
									matcher: "Bash",
									hooks: [{ type: "command", command: "scripts/h0.sh" }],
								},
							],
							SessionStart: [
								{
									matcher: "startup",
									hooks: [{ type: "command", command: "scripts/h1.sh" }],
								},
							],
						},
					},
					null,
					"\t",
				),
			);
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/HOOK-COMMAND-NEW\s+SessionStart scripts\/h1\.sh/);
			expect(r.out).not.toMatch(/HOOK-COMMAND-GONE/);
		});

		it("reports the extra wiring where a script both moves and gains one", () => {
			startFrom(baselinedTree);
			write(
				".claude/settings.json",
				JSON.stringify(
					{
						hooks: {
							PreToolUse: [
								{
									matcher: "Bash",
									hooks: [{ type: "command", command: "scripts/h0.sh" }],
								},
							],
							Stop: [
								{
									matcher: "Bash",
									hooks: [{ type: "command", command: "scripts/h0.sh" }],
								},
							],
							SessionStart: [
								{
									matcher: "startup",
									hooks: [{ type: "command", command: "scripts/h1.sh" }],
								},
							],
							Notification: [
								{
									matcher: "*",
									hooks: [{ type: "command", command: "scripts/h1.sh" }],
								},
							],
						},
					},
					null,
					"\t",
				),
			);
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/HOOK-COMMAND-GONE\s+scripts\/h1\.sh moved from/);
			expect(r.out).toMatch(/HOOK-COMMAND-NEW\s+Notification scripts\/h1\.sh/);
		});

		const bashSettings = (pre: Record<string, unknown>[]) =>
			JSON.stringify(
				{
					hooks: {
						PreToolUse: [
							{
								matcher: "Bash",
								hooks: pre.map((h) => ({ type: "command", ...h })),
							},
						],
						Stop: [
							{
								matcher: "Bash",
								hooks: [{ type: "command", command: "scripts/h0stop.sh" }],
							},
						],
					},
				},
				null,
				"\t",
			);

		it("warns HOOK-COMMAND-COUNT when two entries collide on one key, giving the key and entry counts", () => {
			startFrom(baselinedTree);
			write(
				".claude/settings.json",
				bashSettings([
					{ command: "scripts/h0.sh" },
					{ command: "scripts/h0.sh --extra" },
				]),
			);
			const r = run();
			expect(r.out).toMatch(/HOOK-COMMAND-COUNT/);
			expect(r.out).toMatch(
				/2 distinct hook-command keys against 3 hook entries/,
			);
		});

		it("still warns HOOK-COMMAND-COUNT when two entries share a script and an `if` condition", () => {
			startFrom(baselinedTree);
			const h = { command: "scripts/h0.sh", if: "Bash(*cat *)" };
			write(".claude/settings.json", bashSettings([h, h]));
			expect(run().out).toMatch(
				/2 distinct hook-command keys against 3 hook entries/,
			);
		});

		it("keys one script wired under two `if` conditions as two rows, not a collision (#1604)", () => {
			startFrom(baselinedTree);
			write(
				".claude/settings.json",
				bashSettings([
					{ command: "scripts/h2.sh", if: "Bash(*cat *)" },
					{ command: "scripts/h2.sh", if: "Bash(*sed *)" },
				]),
			);
			const r = run();
			expect(r.out).not.toMatch(/HOOK-COMMAND-COUNT/);
			expect(r.out).toMatch(
				/HOOK-COMMAND-NEW\s+PreToolUse scripts\/h2\.sh if Bash\(\*cat \*\)/,
			);
			expect(r.out).toMatch(
				/HOOK-COMMAND-NEW\s+PreToolUse scripts\/h2\.sh if Bash\(\*sed \*\)/,
			);
			run("--rebaseline", "--no-claim");
			expect(run().out).not.toMatch(/HOOK-COMMAND/);
		});

		it("reports an anchored hook that gained an `if` condition as a condition change, not as gone", () => {
			startFrom(baselinedTree);
			write(
				".claude/settings.json",
				bashSettings([
					{ command: "scripts/h0.sh", if: "Bash(git *)" },
					{ command: "scripts/h1.sh" },
				]),
			);
			const r = run();
			expect(r.out).toMatch(
				/HOOK-COMMAND-GONE\s+PreToolUse scripts\/h0\.sh now runs under another condition, as `PreToolUse scripts\/h0\.sh if Bash\(git \*\)`/,
			);
			expect(r.out).not.toMatch(
				/PreToolUse scripts\/h0\.sh no longer runs as a hook command/,
			);
			expect(r.out).not.toMatch(/HOOK-COMMAND-NEW\s+PreToolUse scripts\/h0/);
		});

		it("--only names a conditioned hook by its whole key", () => {
			startFrom(baselinedTree);
			write(
				".claude/settings.json",
				bashSettings([
					{ command: "scripts/h0.sh", if: "Bash(*cat *)" },
					{ command: "scripts/h1.sh" },
				]),
			);
			const r = run(
				"--rebaseline",
				"--no-claim",
				"--only",
				"PreToolUse scripts/h0.sh if Bash(*cat *)",
			);
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/1 of 1 named row/);
		});

		it("--only drops a named hook row gone from the live tree, as it reports (#1661)", () => {
			startFrom(baselinedTree);
			write(
				".claude/settings.json",
				bashSettings([
					{ command: "scripts/h0.sh", if: "Bash(*cat *)" },
					{ command: "scripts/h1.sh" },
				]),
			);
			const r = run(
				"--rebaseline",
				"--no-claim",
				"--only",
				"PreToolUse scripts/h0.sh,PreToolUse scripts/h0.sh if Bash(*cat *)",
			);
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/1 named row\(s\) dropped/);
			expect(run().out).not.toMatch(
				/HOOK-COMMAND-GONE\s+PreToolUse scripts\/h0/,
			);
		});

		it("counts an exec-form entry by its args, not just command (mantahostels#2301)", () => {
			startFrom(baselinedTree);
			write(
				".claude/settings.json",
				JSON.stringify(
					{
						hooks: {
							PreToolUse: [
								{
									matcher: "Bash",
									hooks: [
										{ type: "command", command: "scripts/h0.sh" },
										{
											type: "command",
											command: "node",
											args: ["scripts/h1.sh"],
										},
									],
								},
							],
							Stop: [
								{
									matcher: "Bash",
									hooks: [{ type: "command", command: "scripts/h0.sh" }],
								},
							],
						},
					},
					null,
					"\t",
				),
			);
			const r = run();
			expect(r.out).not.toMatch(/HOOK-COMMAND-COUNT/);
			expect(r.out).toMatch(
				/PreToolUse scripts\/h1\.sh.*was `scripts\/h1\.sh`, now `node scripts\/h1\.sh`/,
			);
		});
	});

	it("warns SKILL-COUNT when a skill directory appears, giving the new count", () => {
		startFrom(baselinedTree);
		skill("gamma");
		const r = run();
		expect(r.out).toMatch(/SKILL-COUNT/);
		expect(r.out).toMatch(/3/);
	});

	it("counts a symlinked skill as vendored", () => {
		fs.mkdirSync(path.join(dir, ".agents/skills"), { recursive: true });
		fs.renameSync(
			path.join(dir, ".claude/skills/alpha"),
			path.join(dir, ".agents/skills/alpha"),
		);
		fs.symlinkSync(
			path.join(dir, ".agents/skills/alpha"),
			path.join(dir, ".claude/skills/alpha"),
		);
		skill("gamma");
		writeBaseline();
		const r = run("--json");
		expect(r.json().skills.live).toMatchObject({
			vendored: 1,
			own: 2,
			distinct: 3,
		});
	});
});

describe("the pool the rule inventory was taken over", () => {
	it("stays quiet on drift under the threshold", () => {
		startFrom(baselinedTree);
		write("CLAUDE.md", "x".repeat(1050));
		expect(run().status).toBe(0);
		expect(run().out).not.toMatch(/POOL-DRIFT/);
	});

	it("warns POOL-DRIFT once a pool file has moved past it, naming the file and the inventory it puts in doubt", () => {
		startFrom(baselinedTree);
		write("CLAUDE.md", "x".repeat(1200));
		const r = run();
		expect(r.out).toMatch(/POOL-DRIFT/);
		expect(r.out).toMatch(/CLAUDE\.md/);
		expect(r.out).toMatch(/123/);
	});

	it("takes the threshold from the command line", () => {
		startFrom(baselinedTree);
		write("CLAUDE.md", "x".repeat(1050));
		expect(run("--threshold", "1").out).toMatch(/POOL-DRIFT/);
	});

	it("warns POOL-GONE when a pool file has gone missing", () => {
		startFrom(baselinedTree);
		fs.rmSync(path.join(dir, "AGENTS.md"));
		expect(run().out).toMatch(/POOL-GONE/);
	});
});

describe("re-baselining", () => {
	it("re-anchors the digests and keeps the authored verdicts", () => {
		startFrom(baselinedTree);
		write("scripts/guard-two.sh", "#!/bin/sh\necho rule two, reworded\n");
		expect(run().out).toMatch(/GUARD-CHANGED/);

		const r = run("--rebaseline", "--no-claim");
		expect(r.status).toBe(0);
		const next = JSON.parse(fs.readFileSync(path.join(dir, BASELINE), "utf8"));
		expect(next.guards["scripts/guard-two.sh"].verdict).toBe("too late");
		expect(run().out).toMatch(/OK/);
	});

	it("re-anchors the counts too", () => {
		startFrom(baselinedTree);
		skill("gamma");
		run("--rebaseline", "--no-claim");
		expect(run().out).not.toMatch(/SKILL-COUNT/);
	});

	describe("--only (mantahostels#2105)", () => {
		it("re-anchors a named guard and leaves an unnamed one still expired", () => {
			startFrom(baselinedTree);
			write("scripts/guard-one.sh", "#!/bin/sh\necho rule one, reworded\n");
			write("scripts/guard-two.sh", "#!/bin/sh\necho rule two, reworded\n");
			const before = run().out;
			expect(before).toMatch(/guard-one\.sh/);
			expect(before).toMatch(/guard-two\.sh/);

			run("--rebaseline", "--no-claim", "--only", "scripts/guard-one.sh");

			const after = run().out;
			expect(after).not.toMatch(/guard-one\.sh/);
			expect(after).toMatch(/GUARD-CHANGED/);
			expect(after).toMatch(/guard-two\.sh/);
		});

		it("leaves the counts untouched even where they have also drifted", () => {
			startFrom(baselinedTree);
			write("scripts/guard-one.sh", "#!/bin/sh\necho rule one, reworded\n");
			skill("gamma");
			run("--rebaseline", "--no-claim", "--only", "scripts/guard-one.sh");

			const after = run().out;
			expect(after).not.toMatch(/guard-one\.sh/);
			expect(after).toMatch(/SKILL-COUNT/);
		});

		it("re-counts the hook entries alone when named as `hooks` (#1879)", () => {
			startFrom(baselinedTree);
			write(".claude/settings.json", settings({ PreToolUse: 3, Stop: 1 }));
			write("scripts/guard-one.sh", "#!/bin/sh\necho rule one, reworded\n");
			skill("gamma");
			const before = run().out;
			expect(before).toMatch(/HOOK-COUNT/);
			expect(before).toContain("re-anchors with --only hooks");
			expect(before).toContain("re-anchor with --only skills");

			const r = run("--rebaseline", "--no-claim", "--only", "hooks");
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/1 of 1 named row\(s\) \(hooks\)/);

			const after = run().out;
			expect(after).not.toMatch(/HOOK-COUNT/);
			expect(after).toMatch(/guard-one\.sh/);
			expect(after).toMatch(/SKILL-COUNT/);
		});

		it("re-counts the skill directories alone when named as `skills` (#1879)", () => {
			startFrom(baselinedTree);
			write(".claude/settings.json", settings({ PreToolUse: 3, Stop: 1 }));
			skill("gamma");

			const r = run("--rebaseline", "--no-claim", "--only", "skills");
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/1 of 1 named row\(s\) \(skills\)/);

			const after = run().out;
			expect(after).not.toMatch(/SKILL-COUNT/);
			expect(after).toMatch(/HOOK-COUNT/);
		});

		it("re-anchors a named hookCommands key and leaves an unnamed one still expired", () => {
			writeBaseline({
				hookCommands: {
					"PreToolUse scripts/h0.sh": "stale",
					"Stop scripts/h0.sh": "also stale",
				},
			});
			const before = run().out;
			expect(before).toMatch(/PreToolUse scripts\/h0\.sh/);
			expect(before).toMatch(/Stop scripts\/h0\.sh/);

			run("--rebaseline", "--no-claim", "--only", "PreToolUse scripts/h0.sh");

			const after = run().out;
			expect(after).not.toMatch(/PreToolUse scripts\/h0\.sh/);
			expect(after).toMatch(/HOOK-COMMAND/);
			expect(after).toMatch(/Stop scripts\/h0\.sh/);
		});

		it("anchors a HOOK-COMMAND-NEW key, which has no baseline row to name (mantahostels#2648)", () => {
			writeBaseline({
				hookCommands: {
					"PreToolUse scripts/h0.sh": "stale",
					"Stop scripts/h0.sh": "scripts/h0.sh",
				},
			});
			expect(run().out).toMatch(
				/HOOK-COMMAND-NEW\s+PreToolUse scripts\/h1\.sh/,
			);

			const r = run(
				"--rebaseline",
				"--no-claim",
				"--only",
				"PreToolUse scripts/h1.sh",
			);
			expect(r.status).toBe(0);

			const after = run().out;
			expect(after).not.toMatch(/HOOK-COMMAND-NEW/);
			expect(after).toMatch(/HOOK-COMMAND\s+PreToolUse scripts\/h0\.sh/);
		});

		it("re-anchors a named poolFiles row and leaves an unnamed one still drifted", () => {
			startFrom(baselinedTree);
			write("CLAUDE.md", "x".repeat(1200));
			write("AGENTS.md", "y".repeat(700));
			const before = run().out;
			expect(before).toMatch(/CLAUDE\.md is/);
			expect(before).toMatch(/AGENTS\.md is/);

			run("--rebaseline", "--no-claim", "--only", "CLAUDE.md");

			const after = run().out;
			expect(after).not.toMatch(/CLAUDE\.md is/);
			expect(after).toMatch(/POOL-DRIFT/);
			expect(after).toMatch(/AGENTS\.md is/);
		});

		it("takes a comma-separated list of keys", () => {
			startFrom(baselinedTree);
			write("scripts/guard-one.sh", "#!/bin/sh\necho one, reworded\n");
			write("scripts/guard-two.sh", "#!/bin/sh\necho two, reworded\n");
			run(
				"--rebaseline",
				"--no-claim",
				"--only",
				"scripts/guard-one.sh,scripts/guard-two.sh",
			);
			expect(run().out).toMatch(/OK/);
		});

		it("is BROKEN on an empty --only", () => {
			startFrom(baselinedTree);
			const r = run("--rebaseline", "--no-claim", "--only", "");
			expect(r.status).toBe(2);
			expect(r.out).toMatch(/--only named no key/);
		});

		it("is BROKEN on a key naming no row, rather than silently re-anchoring nothing", () => {
			startFrom(baselinedTree);
			write("scripts/guard-one.sh", "#!/bin/sh\necho rule one, reworded\n");
			const r = run(
				"--rebaseline",
				"--no-claim",
				"--only",
				"scripts/guard-onee.sh",
			);
			expect(r.status).toBe(2);
			expect(r.out).toMatch(/no row in the baseline/);
			expect(r.out).toMatch(/scripts\/guard-onee\.sh/);
			expect(run().out).toMatch(/guard-one\.sh/);
		});
	});
});

describe("when it cannot run at all", () => {
	const AtPair = "--at anchors against the tree the measurement was taken on";
	const OnlyPair = "--only names a conditioned hook by its whole key";
	it.each([
		{ flag: "--at", args: ["--at", "HEAD"], advice: true, pair: AtPair },
		{
			flag: "--only",
			args: ["--only", "hooks"],
			advice: false,
			pair: OnlyPair,
		},
		{ flag: "--no-claim", args: ["--no-claim"], advice: false, pair: OnlyPair },
	])(
		"refuses $args outside --rebaseline as a usage error naming --rebaseline; its pair is $pair (#6329)",
		({ flag, args, advice }) => {
			const r = run(...args);
			expect(r.status).toBe(2);
			expect(r.out).toContain(
				`${flag} shapes a re-anchor, so it takes --rebaseline.`,
			);
			expect(r.out.includes("git worktree add")).toBe(advice);
		},
	);

	it("refuses --at beside --touched-by as a re-anchor --touched-by never runs, never sending it to --rebaseline (#6666)", () => {
		const r = run("--touched-by", "HEAD", "--at", "HEAD");
		expect(r.status).toBe(2);
		expect(r.out).toContain(
			"--at shapes a re-anchor, which --touched-by never runs",
		);
		expect(r.out).not.toContain("takes --rebaseline");
	});

	it("is BROKEN with no baseline", () => {
		const r = run();
		expect(r.status).toBe(2);
		expect(r.out).toMatch(/BROKEN/);
	});

	it("is BROKEN on an unreadable baseline", () => {
		startFrom(baselinedTree);
		write(BASELINE, "{ not json");
		expect(run().status).toBe(2);
	});

	it("is BROKEN on a baseline missing a section, and names it", () => {
		write(BASELINE, JSON.stringify({ measuredAt: {} }));
		const r = run();
		expect(r.status).toBe(2);
		expect(r.out).toMatch(
			/missing poolFiles, poolRules, hooks, hookCommands, skills, guards/,
		);
	});
});

describe("the json envelope", () => {
	it("carries the live and baselined figures side by side", () => {
		startFrom(baselinedTree);
		write(".claude/settings.json", settings({ PreToolUse: 3, Stop: 1 }));
		const j = run("--json").json();
		expect(j.outcome).toBe("WARN");
		expect(j.hooks).toMatchObject({
			live: { total: 4 },
			baseline: { total: 3 },
		});
	});
});

describe("a git that will not answer (#3068)", () => {
	it("is BROKEN, never read as a tree that is no git repo", () => {
		startFrom(baselinedTree);
		const exitsOne = path.join(dir, "git");
		fs.writeFileSync(exitsOne, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
		const r = runInProcess(SCRIPT, ["--root", dir, "--rebaseline"], {
			env: { ...process.env, GITHUB_ACTIONS: "", WFC_GIT: exitsOne },
		});
		expect(r.status).toBe(2);
		expect(`${r.stdout}${r.stderr}`).toMatch(/BROKEN[\s\S]*--git-dir failed/);
	});
});
