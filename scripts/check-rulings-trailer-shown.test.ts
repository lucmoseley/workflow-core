// @vitest-environment node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { installRulingsTrailerHook } from "./lib/commit-msg-testkit.ts";
import { buildEntry, writeRegister } from "./lib/rulings-testkit.ts";
import {
	anchor,
	buildAnswer,
	buildCall,
	buildTrailerKit,
	COMMIT_COMMAND,
	READ_ONCE,
	SID,
	withLine,
} from "./lib/rulings-trailer-testkit.ts";

describe("the split between naming and reading (#8553)", () => {
	const {
		commitFromShell,
		buildEnv,
		checkLog,
		dir,
		fakeShellRunning,
		git,
		land,
		start,
		write,
		writeTranscript,
	} = buildTrailerKit(installRulingsTrailerHook);
	const editFar = (text: string) => write("g.md", withLine(20, text));
	const latches = () => path.join(dir(), ".claude", "tmp", "markers");

	it("stops a far change once with the statements, then passes it unchanged with no trailer", async () => {
		start([
			buildEntry("R1", { governs: ["g.md"] }),
			buildEntry("R2", { governs: ["g.md"] }),
		]);
		editFar("one");
		const first = await land();
		expect(first.status).toBe(1);
		expect(first.out).toContain('R1 (binding) — "statement of R1"');
		expect(first.out).toContain('R2 (binding) — "statement of R2"');
		expect(first.out).toContain("none need be named");
		expect(first.out).not.toContain("does not hold");
		expect((await land()).status).toBe(0);
		const logged = fs.readFileSync(checkLog(), "utf8");
		expect(JSON.parse(logged)).toMatchObject({
			ids: ["R1", "R2"],
			outcome: "shown",
		});
	});

	it("passes a later commit first time, and shows only a ruling added or reworded since", async () => {
		const one = buildEntry("R1", { governs: ["g.md"] });
		start([one]);
		editFar("one");
		await land();
		expect((await land()).status).toBe(0);
		editFar("two");
		expect((await land()).status).toBe(0);
		writeRegister(dir(), [one, buildEntry("R2", { governs: ["g.md"] })]);
		editFar("three");
		const added = await land();
		expect(added.status).toBe(1);
		expect(added.out).toContain('R2 (binding) — "statement of R2"');
		expect(added.out).not.toContain("statement of R1");
		writeRegister(dir(), [
			{ ...one, statement: "reworded" },
			buildEntry("R2", { governs: ["g.md"] }),
		]);
		const reworded = await land();
		expect(reworded.out).toContain('R1 (binding) — "reworded"');
		expect(reworded.out).not.toContain("statement of R2");
		expect((await land()).status).toBe(0);
	});

	it("prints a ruling 14 lines from the change (the R949-1 catch)", async () => {
		const file = "docs/brand/brand-sheet.md";
		write(file, withLine(2, `rule ${anchor("R949-1")}`));
		start([buildEntry("R949-1", { governs: [file] })]);
		write(file, withLine(16, "new", withLine(2, `rule ${anchor("R949-1")}`)));
		const r = await land();
		expect(r.status).toBe(1);
		expect(r.out).toContain('R949-1 (binding) — "statement of R949-1"');
	});

	it("prints both in one refusal, and refuses the near one until named, however often shown", async () => {
		write("g.md", withLine(5, `rule ${anchor("R1")}`));
		start([
			buildEntry("R1", { governs: ["g.md"] }),
			buildEntry("R2", { governs: ["g.md"] }),
		]);
		write("g.md", withLine(6, "new", withLine(5, `rule ${anchor("R1")}`)));
		const r = await land();
		expect(r.out).toContain("trailer naming R1\n");
		expect(r.out).toContain('R2 (binding) — "statement of R2"');
		const again = await land();
		expect(again.out).toContain("trailer naming R1\n");
		expect(again.out).not.toContain("statement of R2");
		expect((await land("Edit\n\nRulings: R1")).status).toBe(0);
	});

	it("prints no ruling again that a refusal printed or a trailer named", async () => {
		start([
			buildEntry("R1", { governs: ["g.md"] }),
			buildEntry("R2", { governs: ["g.md"] }),
		]);
		write("g.md", withLine(5, `rule ${anchor("R1")}`));
		expect((await land("Edit\n\nRulings: R1, R2")).status).toBe(0);
		write("g.md", withLine(20, "one", withLine(5, `rule ${anchor("R1")}`)));
		expect((await land()).status).toBe(0);
	});

	it("names what is still to be read where the rulings to name fill the refusal", async () => {
		const long = "word ".repeat(700).trim();
		start([
			buildEntry("R1", { governs: ["g.md"], statement: long }),
			buildEntry("R2", { governs: ["g.md"], statement: long }),
		]);
		write("g.md", withLine(5, `rule ${anchor("R1")}`));
		const r = await land();
		expect(r.out).toContain("trailer naming R1");
		expect(r.out).toContain("printed when the same commit is next run: R2");
	});

	it("still refuses a departure from a far ruling that binds in full", async () => {
		start([buildEntry("R1", { governs: ["g.md"] })]);
		editFar("one");
		const r = await land(
			"Edit\n\nRulings: R1 departed from its means — modified: a reason",
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("R1 binds fully");
	});

	it("shows a ruling again after a compaction", async () => {
		start([buildEntry("R1", { governs: ["g.md"] })]);
		editFar("one");
		await land();
		expect((await land()).status).toBe(0);
		spawnSync("bash", [path.join(__dirname, "clear-rule-latch.sh")], {
			cwd: dir(),
			env: buildEnv(),
			input: JSON.stringify({ session_id: SID }),
		});
		editFar("two");
		expect((await land()).out).toContain(READ_ONCE);
		expect((await land()).status).toBe(0);
	});

	it("shows a subagent what its parent has seen, and the parent nothing twice", async () => {
		start([buildEntry("R1", { governs: ["g.md"] })]);
		editFar("one");
		const landFromShell = () => {
			git(["add", "-A"]);
			return commitFromShell("Edit");
		};
		await land();
		expect((await land()).status).toBe(0);
		writeTranscript(null, [
			buildCall("main-1"),
			buildAnswer("main-1"),
			buildCall("main-2", "cat scripts/commit-paths.js"),
		]);
		writeTranscript("b7", [buildCall("sub-1")]);
		editFar("two");
		expect(landFromShell().out).toContain(READ_ONCE);
		expect(landFromShell().status).toBe(0);
		writeTranscript("b7", [buildCall("sub-1"), buildAnswer("sub-1")]);
		writeTranscript(null, [
			buildCall("main-2"),
			buildAnswer("main-2", { backgroundTaskId: "b1" }),
		]);
		editFar("three");
		expect(landFromShell().status).toBe(0);
	});

	it.each([
		{
			name: "two agents run one command at once",
			why: "2 of this session's agents are running this same command",
			arrange: () => writeTranscript("b7", [buildCall("sub-1")]),
		},
		{
			name: "no running call launched the commit",
			why: "no running call of this session or its subagents matches this commit's shell",
			arrange: () => {
				writeTranscript(null, [buildCall("main-1", "git commit -m other")]);
				writeTranscript("b7", [buildCall("sub-1", "git log")]);
			},
		},
		{
			name: "no session is named",
			why: "no session id reaches this commit",
			arrange: () => {
				vi.stubEnv("CLAUDE_CODE_SESSION_ID", "");
			},
		},
		{
			name: "the record cannot be written",
			why: "EISDIR",
			arrange: () =>
				fs.mkdirSync(
					path.join(latches(), `.rule-injected-rulings-shown-main-${SID}`),
					{ recursive: true },
				),
		},
	])(
		"says what failed and takes the ids on the trailer where $name",
		async ({ why, arrange }) => {
			start([buildEntry("R1", { governs: ["g.md"] })]);
			fakeShellRunning(COMMIT_COMMAND);
			vi.spyOn(Atomics, "wait").mockReturnValue("timed-out");
			arrange();
			editFar("one");
			const r = await land();
			expect(r.status).toBe(1);
			expect(r.out).toContain(why);
			expect(r.out).toContain('R1 (binding) — "statement of R1"');
			expect((await land("Edit\n\nRulings: R1")).status).toBe(0);
		},
	);

	it("prints a long set in readable parts, each ruling once", async () => {
		const all = Array.from({ length: 59 }, (_, i) => `R${i + 1}`);
		start(
			all.map((id) =>
				buildEntry(id, {
					governs: ["g.md"],
					statement: `${id}: ${"word ".repeat(36)}`.trim(),
				}),
			),
		);
		editFar("one");
		const printed: string[] = [];
		let r = await land();
		for (let stops = 0; r.status !== 0 && stops < 5; stops++) {
			expect(r.out.length).toBeLessThan(10_000);
			printed.push(
				...[...r.out.matchAll(/^ {2}(R\d+) \(/gm)].map((m) => String(m[1])),
			);
			r = await land();
		}
		expect(r.status).toBe(0);
		expect(printed).toEqual(all);
	});
});
