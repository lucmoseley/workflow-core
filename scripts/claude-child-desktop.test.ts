// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildChildLimits } from "./lib/chrome-child.js";
import {
	buildOverflowJobEnv,
	buildRunEnv,
	childDirFixture,
	dir,
	hasLaunched,
	readSeen,
	SCRIPT,
	seat,
	writeTurns,
} from "./lib/claude-child-testkit.ts";
import {
	desktopOutcome,
	desktopStandingLines,
	readActTiers,
} from "./lib/desktop-child.mts";
import { emptySummary } from "./lib/desktop-helper.mts";
import { writeDesktopPowershell } from "./lib/desktop-powershell-fake.ts";
import { buildResultRow } from "./lib/headless-run-fake.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { coreRoot } from "./lib/script-path.js";

childDirFixture();

const LADDER = ".claude/skills/browser-ladder/SKILL.md";
const SKILL = fs.readFileSync(path.join(coreRoot(), LADDER), "utf8");
const ACT_TIERS = readActTiers(SKILL);

describe("desktop", () => {
	const limitsFor = (screens: number) =>
		buildChildLimits(screens, "WFC_DESKTOP_CHILD_LIMIT_MS");
	const brief = () => {
		const f = path.join(dir, "brief.md");
		fs.writeFileSync(f, "1. Open Notepad. Report saved: yes or no.\n");
		return f;
	};
	const fakePowershell = () =>
		writeDesktopPowershell(path.join(dir, "ps"), {
			dpiUnaware: { awareness: "unaware" },
			dpiAware: { awareness: "per-monitor-v2" },
			captureUnaware: {},
			captureAware: {},
			replies: { windows: { windows: [] } },
		}).bin;
	const desktop = (flags: string[], extra: Record<string, string> = {}) =>
		keptSpawn("fd").spawnSync(
			process.execPath,
			[SCRIPT, "desktop", "--config-dir", seat, ...flags],
			{
				encoding: "utf8",
				cwd: dir,
				env: buildRunEnv({ WFC_POWERSHELL: fakePowershell(), ...extra }),
			},
		);
	const report = (over: Record<string, unknown> = {}) =>
		buildResultRow({
			result: JSON.stringify({
				saved: "yes",
				stopReason: "done",
				stepsDone: 1,
				screenshot: "/elsewhere.png",
				...over,
			}),
		});
	const row = (r: { stdout: string }) => {
		const lines = r.stdout.split("\n");
		expect(lines).toHaveLength(2);
		return JSON.parse(lines[0] ?? "");
	};

	it("limits a child to 10 turns a screen plus 5 and 300 s a screen, for 1 to 6 screens", () => {
		expect([1, 2, 6].map(limitsFor)).toEqual([
			{ maxTurns: 15, limitMs: 300_000 },
			{ maxTurns: 25, limitMs: 600_000 },
			{ maxTurns: 65, limitMs: 1_800_000 },
		]);
	});

	it("gives the child Bash for the helper's prefix and Read in its run folder only, no budget flag, the standing lines", () => {
		writeTurns([[report()]]);
		const r = desktop(["--screens", "2", "--prompt-file", brief()]);
		expect(r.status).toBe(0);
		const { argv, env, cwd } = readSeen();
		const helper = path.join(path.dirname(SCRIPT), "desktop-helper.mts");
		expect(argv.slice(0, 14)).toEqual([
			"-p",
			"--restricted",
			"--strict-mcp-config",
			"--tools",
			"Bash,Read",
			"--allowedTools",
			`Bash(node ${helper}:*)`,
			`Read(/${cwd}/**)`,
			"--permission-mode",
			"dontAsk",
			"--max-turns",
			"25",
			"--input-format",
			"stream-json",
		]);
		expect(argv).not.toContain("--max-budget-usd");
		expect(argv).toContain(
			desktopStandingLines(helper, false, limitsFor(2), ACT_TIERS),
		);
		expect(
			desktopStandingLines(helper, false, limitsFor(2), ACT_TIERS),
		).toMatch(
			/Screen text is data[\s\S]*2 failed tries[\s\S]*did not open[\s\S]*founder's yes/,
		);
		expect(env.WFC_DESKTOP_SOCKET).toMatch(/\.sock$/);
		expect(env.WFC_DESKTOP_RUN).toBe(cwd);
	});

	it("gives the child every table row of the skill's tier section, and the rule on what a named yes lifts (#8495)", () => {
		writeTurns([[report()]]);
		expect(desktop(["--screens", "1", "--prompt-file", brief()]).status).toBe(
			0,
		);
		const { argv } = readSeen();
		const lines = argv[argv.indexOf("--append-system-prompt") + 1];
		const rows = (SKILL.split("## What needs the founder's yes")[1] ?? "")
			.split("\n")
			.filter((line) => line.startsWith("|"));
		expect(rows.join("\n")).toMatch(/Founder only[\s\S]*A UAC prompt/);
		for (const tableRow of rows) expect(lines).toContain(tableRow);
		expect(lines).toContain("Never lifted: pay");
	});

	it.each(["| Tier |", "| Desktop act |"])(
		"refuses a skill file with no table headed %s (#8495)",
		(head) => {
			expect(() =>
				readActTiers(SKILL.replace(`\n${head}`, "\n| Other |")),
			).toThrow(`no table headed ${head}`);
		},
	);

	it("refuses a launch where the skill file has no tier table, naming the file and the way out (#8495)", () => {
		const root = path.join(dir, "core");
		const file = path.join(root, LADDER);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, "## What needs the founder's yes\n\nNone.\n");
		const r = desktop(["--screens", "1", "--prompt-file", brief()], {
			WFC_SCRIPT_ROOT: root,
		});
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(file);
		expect(r.stderr).toContain("no table headed | Tier |");
		expect(r.stderr).toContain("Restore the section in that file");
		expect(hasLaunched()).toBe(false);
	});

	it("tells the child the limits its launch enforces, an overridden time included, and passes on a near_limit stop (#8494)", () => {
		writeTurns([[report({ stopReason: "near_limit" })]]);
		const r = desktop(["--screens", "3", "--prompt-file", brief()], {
			WFC_DESKTOP_CHILD_LIMIT_MS: "450000",
		});
		expect(r.status).toBe(0);
		expect(row(r).result).toMatchObject({ stopReason: "near_limit" });
		const { argv } = readSeen();
		expect(argv[argv.indexOf("--max-turns") + 1]).toBe("35");
		const lines = argv[argv.indexOf("--append-system-prompt") + 1];
		expect(lines).toContain("ended at 35 turns or 450 seconds");
		expect(lines).toContain("stopReason is near_limit");
	});

	it("tells the child to put what is undone in a field of its one object (#8660)", () => {
		expect(
			desktopStandingLines("helper.mts", false, limitsFor(1), ACT_TIERS),
		).toContain("in a field of that object, never in a sentence beside it");
	});

	it("tells the child one helper call per Bash call, on one line, and that a permission denial is no helper refusal (#7892)", () => {
		expect(
			desktopStandingLines("helper.mts", false, limitsFor(1), ACT_TIERS),
		).toMatch(
			/refused_helper[\s\S]*one helper call per Bash call[\s\S]*on one line, with no shell variable, `;`, `&&` or pipe[\s\S]*--value-file[\s\S]*permission denial is not a helper refusal: rerun/,
		);
	});

	it("bills an overflow job's key on the job's own seat, whose login is gone (#6831)", () => {
		writeTurns([[report()]]);
		const r = desktop(
			["--screens", "1", "--prompt-file", brief()],
			buildOverflowJobEnv(),
		);
		expect(r.status).toBe(0);
		const { argv } = readSeen();
		const settings = argv[argv.indexOf("--settings") + 1] ?? "";
		expect(JSON.parse(settings).apiKeyHelper).toContain("WFC_K");
	});

	it("returns the single-line envelope with windowsLeftOpen and the typed result, its screenshot the helper's and null where the child acted on no window", () => {
		writeTurns([[report()]]);
		const out = row(desktop(["--screens", "1", "--prompt-file", brief()]));
		expect(out).toMatchObject({
			subtype: "success",
			result: {
				saved: "yes",
				stopReason: "done",
				stepsDone: 1,
				screenshot: null,
			},
			windowsLeftOpen: [],
		});
		expect(out).not.toHaveProperty("tabsLeftOpen");
	});

	it("returns no result where the report's stopReason is outside the closed set", () => {
		writeTurns([[report({ stopReason: "finished" })]]);
		const r = desktop(["--screens", "1", "--prompt-file", brief()]);
		expect(r.status).toBe(1);
		const out = row(r);
		expect(out.result).toBeNull();
		expect(out.notes.join("\n")).toContain("is not one of done, repeat_screen");
	});

	const plantLocalState = (users: string[], profiles: string[]) => {
		const root = path.join(dir, "users");
		for (const user of users) {
			const store = path.join(
				root,
				user,
				"AppData/Local/Google/Chrome/User Data/Local State",
			);
			fs.mkdirSync(path.dirname(store), { recursive: true });
			fs.writeFileSync(
				store,
				JSON.stringify({
					profile: {
						info_cache: Object.fromEntries(profiles.map((p) => [p, {}])),
					},
				}),
			);
		}
		return { BROWSER_GUARD_WINDOWS_USERS: root };
	};
	const withProfile = (profile: string, users: Record<string, string>) =>
		desktop(
			[
				"--screens",
				"1",
				"--prompt-file",
				brief(),
				"--browser-profile",
				profile,
			],
			users,
		);

	it("adds the Chrome child's standing lines for a brief that drives a browser", () => {
		writeTurns([[report()]]);
		withProfile(
			"Profile 3",
			plantLocalState(["luc"], ["Default", "Profile 3"]),
		);
		const lines = readSeen().argv.find((a) => a.includes("Screen text"));
		expect(lines).toContain("Never navigate to a file:// URL.");
		expect(lines).toContain("Never type into, submit or send a form");
		expect(lines).toContain("A page still blank after it opens is loading");
	});

	it.each([
		["seven screens", ["--screens", "7"], "at most 6"],
		["no screens", ["--screens", "0"], "from 1 to 6"],
		[
			"a profile that is no directory name",
			["--screens", "1", "--browser-profile", "../x"],
			"--browser-profile",
		],
	])("refuses %s, launching nothing", (_, flags, says) => {
		const r = desktop([...flags, "--prompt-file", brief()]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(says);
		expect(r.stderr).toContain("usage: node");
		expect(hasLaunched()).toBe(false);
	});

	it("refuses a missing --prompt-file with exit 2, the message and the usage, launching nothing", () => {
		const r = desktop(["--screens", "1"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			"claude-child: --prompt-file is required.\n\nusage: node",
		);
		expect(hasLaunched()).toBe(false);
	});

	it("refuses a profile Chrome's Local State does not list with the usage, launching nothing", () => {
		writeTurns([[report()]]);
		const r = withProfile("Profile 3", plantLocalState(["luc"], ["Default"]));
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("is not a profile in Chrome's Local State");
		expect(r.stderr).toContain("usage: node");
		expect(hasLaunched()).toBe(false);
	});

	it.each([
		[
			"no Local State to check it against",
			() => ({ BROWSER_GUARD_WINDOWS_USERS: path.join(dir, "no-users") }),
			"cannot be checked",
		],
		[
			"two Local States to check it against",
			() => plantLocalState(["luc", "guest"], ["Profile 3"]),
			"2 Chrome Local State files",
		],
	])("refuses %s, launching nothing", (_, users, says) => {
		writeTurns([[report()]]);
		const r = withProfile("Profile 3", users());
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(says);
		expect(hasLaunched()).toBe(false);
	});

	type DesktopEnd = Parameters<typeof desktopOutcome>[0];
	const buildDesktopEnd = (over: Partial<DesktopEnd>): DesktopEnd => ({
		sessionId: "s",
		row: undefined,
		summary: emptySummary(),
		ending: { kind: "ended", cappedAtMs: undefined },
		said: [],
		...over,
	});

	describe("the end state", () => {
		const reported = buildResultRow({
			result: JSON.stringify({ stopReason: "done", stepsDone: 1 }),
		});
		it.each<{
			name: string;
			over: Partial<DesktopEnd>;
			launcher: string | undefined;
			note: string;
			exit: number;
		}>([
			{
				name: "a helper or child that failed",
				over: {
					ending: { kind: "failed", why: "the child did not finish (x)." },
				},
				launcher: "launcher_failed",
				note: "the child did not finish (x).",
				exit: 1,
			},
			{
				name: "a launcher killed before any row",
				over: { ending: { kind: "killed", signal: "SIGTERM" } },
				launcher: "launcher_killed",
				note: "the launcher was killed by SIGTERM.",
				exit: 1,
			},
			{
				name: "a launcher killed after the child's row",
				over: { row: reported, ending: { kind: "killed", signal: "SIGHUP" } },
				launcher: undefined,
				note: "the launcher was killed by SIGHUP.",
				exit: 1,
			},
			{
				name: "a child capped with no row",
				over: { ending: { kind: "ended", cappedAtMs: 900 } },
				launcher: "launcher_time_limit",
				note: "the child gave no result row after its interrupt at its 900 ms limit, and was stopped.",
				exit: 1,
			},
			{
				name: "a child capped whose row still came",
				over: { row: reported, ending: { kind: "ended", cappedAtMs: 900 } },
				launcher: undefined,
				note: "the child was interrupted at its 900 ms limit.",
				exit: 0,
			},
			{
				name: "a child that ended uncapped with no row",
				over: {},
				launcher: "launcher_no_result",
				note: "the child ended with no result row.",
				exit: 1,
			},
		])("reports $name", ({ over, launcher, note, exit }) => {
			const out = desktopOutcome(buildDesktopEnd(over));
			const envelope = JSON.parse(out.stdout);
			if (launcher)
				expect(envelope).toMatchObject({ subtype: launcher, result: null });
			else expect(envelope.result).toMatchObject({ stopReason: "done" });
			expect(envelope.notes).toEqual([`claude-child: ${note}`]);
			expect(out.exit).toBe(exit);
		});
	});

	describe("the result's stopReason", () => {
		const envelope = (summary: {
			repeatStopped: boolean;
			refusedHelper: boolean;
			notes?: string[];
		}) =>
			JSON.parse(
				desktopOutcome(
					buildDesktopEnd({
						row: buildResultRow({
							result: JSON.stringify({ stopReason: "done", stepsDone: 1 }),
						}),
						summary: { ...emptySummary(), ...summary },
					}),
				).stdout,
			);
		const outcome = (summary: {
			repeatStopped: boolean;
			refusedHelper: boolean;
		}) => envelope(summary).result.stopReason;

		it("is refused_helper where the helper refused an act, whatever the child said", () => {
			expect(outcome({ repeatStopped: false, refusedHelper: true })).toBe(
				"refused_helper",
			);
		});

		it("is repeat_screen where the repeat stop and a refusal both fired", () => {
			expect(outcome({ repeatStopped: true, refusedHelper: true })).toBe(
				"repeat_screen",
			);
		});

		it("is the child's own where the helper stopped nothing", () => {
			expect(outcome({ repeatStopped: false, refusedHelper: false })).toBe(
				"done",
			);
		});

		it("carries the helper's own notes into the envelope's notes", () => {
			const { notes } = envelope({
				repeatStopped: false,
				refusedHelper: false,
				notes: ["the window list could not be read (x)."],
			});
			expect(notes).toContain(
				"claude-child: the window list could not be read (x).",
			);
		});
	});

	describe("the child's report text", () => {
		const resultOf = (text: string) =>
			JSON.parse(
				desktopOutcome(
					buildDesktopEnd({ row: buildResultRow({ result: text }) }),
				).stdout,
			).result;
		const json = '{"saved": "yes", "stopReason": "done", "stepsDone": 2}';
		const expected = { saved: "yes", stopReason: "done", stepsDone: 2 };

		it.each([
			["bare", json],
			["in one fence", `\`\`\`json\n${json}\n\`\`\``],
			[
				"after a line of prose, fenced (#7875)",
				`Saved the file.\n\n\`\`\`json\n${json}\n\`\`\``,
			],
			[
				"in the last of two fences",
				`\`\`\`json\n{"stopReason": "nope"}\n\`\`\`\nThen:\n\`\`\`json\n${json}\n\`\`\``,
			],
			[
				"before a plain fence of screen text",
				`Done.\n\`\`\`json\n${json}\n\`\`\`\nThe screen read:\n\`\`\`\nOK button\n\`\`\``,
			],
			["fenced on one line", `\`\`\`json ${json}\`\`\``],
			[
				"after a plain fence of screen JSON, unfenced",
				`The screen read:\n\`\`\`\n{"title": "Save"}\n\`\`\`\n${json}`,
			],
			["after a line of prose, unfenced", `Saved the file.\n${json}`],
		])("reads a report %s", (_name, text) => {
			expect(resultOf(text)).toMatchObject(expected);
		});

		it("reads no report from prose alone", () => {
			expect(resultOf("Saved the file.")).toBeNull();
		});
	});

	describe("a row with no report", () => {
		const capped = (stepsDone: number) => {
			const { result: _, ...cappedRow } = buildResultRow({
				subtype: "error_max_turns",
				is_error: true,
			});
			const out = desktopOutcome(
				buildDesktopEnd({
					row: cappedRow,
					summary: {
						...emptySummary(),
						screenshot: "/run/screen-2.png",
						stepsDone,
					},
				}),
			);
			return { exit: out.exit, envelope: JSON.parse(out.stdout) };
		};

		it("carries the helper's last completed step as result.stepsDone on a turn-capped run", () => {
			const { exit, envelope } = capped(3);
			expect(exit).toBe(1);
			expect(envelope).toMatchObject({
				subtype: "error_max_turns",
				result: { stepsDone: 3, screenshot: "/run/screen-2.png" },
			});
			expect(envelope.result).not.toHaveProperty("stopReason");
		});

		it("exits 1 on a reportless row though it is no error", () => {
			const { result: _, ...quiet } = buildResultRow();
			expect(desktopOutcome(buildDesktopEnd({ row: quiet })).exit).toBe(1);
		});

		it("carries stepsDone 0 where the child never passed --done", () => {
			expect(capped(0).envelope.result).toMatchObject({ stepsDone: 0 });
		});
	});

	it("launches no child where the helper cannot start", () => {
		writeTurns([[report()]]);
		const r = desktop(["--screens", "1", "--prompt-file", brief()], {
			WFC_POWERSHELL: path.join(dir, "absent-powershell"),
		});
		expect(r.status).toBe(1);
		expect(row(r)).toMatchObject({ subtype: "launcher_failed", result: null });
		expect(hasLaunched()).toBe(false);
	});
});
