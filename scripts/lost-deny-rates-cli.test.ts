// @vitest-environment node

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	addGuard,
	buildDenyRecord,
	buildFixtureRoot,
	buildLostRecord,
	callRecord,
	corpusDir,
	ROOT,
	type Row,
	report,
	reportAt,
	SCRIPT,
	SETTINGS,
	tempDir,
	text,
	writeSelfPlugin,
} from "./lib/lost-deny-rates-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

const JUNK_SETTINGS = {
	hooks: {
		PreToolUse: [
			{
				matcher: "Bash",
				hooks: [{ command: "scripts/denier.sh", if: "junk" }],
			},
		],
	},
};

const WARN_ONLY_NEEDLES = {
	guards: { "denier.sh": { needles: [{ id: "w", kind: "warn", text: "x" }] } },
};

describe("the rows", () => {
	it("divides denies by the true population, not by the calls spoken on", () => {
		const records: unknown[] = [buildDenyRecord("u1", "REFUSED")];
		for (let i = 0; i < 99; i++)
			records.push(callRecord(`git log -${i}`, "2026-09-01T00:00:00.000Z"));
		records.push(callRecord("git status"));
		const row = report(records).row();
		expect(row.population).toBe(100);
		expect(row.spoke).toBe(1);
		expect(row.ratePct).toBeCloseTo(1, 6);
	});

	it("multiplies losses by the rate to get expected escapes", () => {
		const records: unknown[] = [buildDenyRecord("u1", "REFUSED")];
		for (let i = 0; i < 100; i++)
			records.push(callRecord(`git log -${i}`, "2026-09-01T00:00:00.000Z"));
		for (let i = 0; i < 50; i++)
			records.push(
				buildLostRecord("denier.sh", `tu${i}`, "2026-09-01T00:00:00.000Z"),
			);
		expect(report(records).row().expected).toBeCloseTo(0.5, 6);
	});

	it("reports a guard whose trigger cannot be read as unknown, never zero", () => {
		const row = reportAt(buildFixtureRoot(JUNK_SETTINGS), [
			callRecord("git status"),
		]).row();
		expect(row.unknown).toBeTruthy();
		expect(row.population).toBeNull();
		expect(row.ratePct).toBeNull();
		expect(row.expected).toBeNull();
	});

	it("sorts an unknown guard first, so it cannot be read past", () => {
		const root = buildFixtureRoot(
			{
				hooks: {
					PreToolUse: [
						...JUNK_SETTINGS.hooks.PreToolUse,
						{
							matcher: "Bash",
							hooks: [{ command: "scripts/aaa-denier.sh", if: "Bash(git *)" }],
						},
					],
				},
			},
			{
				guards: {
					"aaa-denier.sh": {
						needles: [{ id: "a", kind: "deny", text: "REFUSED" }],
					},
				},
			},
		);
		addGuard(root, "aaa-denier.sh", 'echo \'{"permissionDecision":"deny"}\'');
		const { rows } = reportAt(root, [
			callRecord("git status"),
			buildDenyRecord("u1", "REFUSED"),
			buildLostRecord("aaa-denier.sh", "tu9", "2026-09-01T00:00:00.000Z"),
		]);
		expect(rows.map((r) => [r.guard, r.expected === null])).toEqual([
			["denier.sh", true],
			["aaa-denier.sh", false],
		]);
	});

	it("orders two guards with no expected figure, registered in reverse, alphabetically — never NaN-unspecified", () => {
		const root = buildFixtureRoot({
			hooks: {
				PreToolUse: [
					{
						matcher: "Bash",
						hooks: [{ command: "scripts/zzz-denier.sh", if: "junk" }],
					},
					...JUNK_SETTINGS.hooks.PreToolUse,
				],
			},
		});
		addGuard(root, "zzz-denier.sh", 'echo \'{"permissionDecision":"deny"}\'');
		expect(reportAt(root, []).rows.map((r) => r.guard)).toEqual([
			"denier.sh",
			"zzz-denier.sh",
		]);
	});

	it("reads a deny-capable guard with no deny needle registered as unknown, not a measured zero", () => {
		const row = reportAt(buildFixtureRoot(SETTINGS, WARN_ONLY_NEEDLES), [
			callRecord("git status"),
		]).row();
		expect(row.population).toBe(1);
		expect(row.ratePct).toBeNull();
		expect(row.expected).toBeNull();
		expect(row.noDenyNeedle).toBe(true);
	});
});

describe("the text report", () => {
	const warnerRoot = () =>
		buildFixtureRoot(
			{
				hooks: {
					PreToolUse: [
						{
							matcher: "Bash",
							hooks: [{ command: "scripts/warner.sh", if: "Bash(npm *)" }],
						},
					],
				},
			},
			{},
		);

	it("tells an unreadable trigger apart from a guard nothing called", () => {
		const out = text(buildFixtureRoot(JUNK_SETTINGS), []);
		expect(out).toContain("unknown (trigger)");
		expect(out).not.toContain("unknown (no calls)");
	});

	it("labels a guard with a readable trigger and no calls as such", () => {
		const out = text(ROOT, []);
		expect(out).toContain("unknown (no calls)");
		expect(out).not.toContain("unknown (trigger)");
	});

	it("labels a guard with a readable trigger, calls, and no deny needle registered", () => {
		const out = text(buildFixtureRoot(SETTINGS, WARN_ONLY_NEEDLES), [
			callRecord("git status"),
		]);
		expect(out).toContain("unknown (no deny needle)");
		expect(out).not.toContain("unknown (no calls)");
		expect(out).not.toContain("unknown (trigger)");
	});

	it("tells a guard that cannot deny from one whose needle is missing (mantahostels#3350)", () => {
		const out = text(
			warnerRoot(),
			[callRecord("npm test")],
			"--scope",
			"nondeny",
		);
		expect(out).toContain("n/a (cannot deny)");
		expect(out).not.toContain("unknown (no deny needle)");
		expect(out).toContain("cannot deny at all");
		expect(out).not.toContain("have NO RATE");
	});

	it("reports the scope and the guard count it priced (mantahostels#3350)", () => {
		expect(text(ROOT, [])).toContain("SCOPE   deny — 1 PreToolUse guard(s)");
	});

	it("prints a non-deny guard's loss % off its true population (mantahostels#3350)", () => {
		const records = [
			...["npm a", "npm b", "npm c", "npm d"].map((c) => callRecord(c)),
			{
				timestamp: "2026-09-01T00:00:00.000Z",
				attachment: {
					type: "hook_cancelled",
					hookEvent: "PreToolUse",
					command: "scripts/warner.sh",
					toolUseID: "tu1",
				},
			},
		];
		const root = warnerRoot();
		expect(
			reportAt(root, records, "--scope", "nondeny").row("warner.sh").lossPct,
		).toBe(25);
		expect(text(root, records, "--scope", "nondeny")).toContain("25.0000");
	});

	it("names a nonzero skipped-line count and stays silent at zero — mantahostels#3307", () => {
		expect(text(ROOT, [callRecord("git status")])).not.toContain(
			"malformed line",
		);
		expect(
			text(ROOT, ["garbage", "{nope", "]", callRecord("git status")]),
		).toContain("3 malformed line(s) skipped");
	});

	it("names a nonzero count of records zeroed by a crash apart from malformed lines (#5775)", () => {
		const records = [
			`\0\0\0${JSON.stringify(callRecord("git status"))}`,
			callRecord("git status"),
		];
		const out = text(ROOT, records);
		expect(out).toContain(
			"1 record(s) zeroed by a crash within otherwise-readable transcripts",
		);
		expect(out).not.toContain("malformed line");
		expect(report(records).corpus.zeroed).toBe(1);
	});
});

describe("main — the CLI surface", () => {
	function run(...args: string[]) {
		const r = runInProcess(SCRIPT, args);
		return { ...r, json: () => JSON.parse(r.stdout) };
	}

	it("refuses an unknown flag, naming it, rather than running the census without it", () => {
		const { status, stderr } = run("--dir", corpusDir, "--jsn");
		expect(status).toBe(2);
		expect(stderr).toContain("unknown flag: --jsn");
	});

	it("prints its usage on --help and exits 0", () => {
		const { status, stdout } = run("--help");
		expect(status).toBe(0);
		expect(stdout).toContain("--scope deny|nondeny|all");
	});

	it("refuses a --dir with no path after it", () => {
		const { status, stderr } = run("--dir");
		expect(status).toBe(2);
		expect(stderr).toContain("--dir needs a value");
	});

	it("refuses a --dir that cannot be read, distinctly from an empty corpus", () => {
		const { status, stderr } = run("--dir", join(corpusDir, "does-not-exist"));
		expect(status).toBe(2);
		expect(stderr).toContain("cannot read the corpus directory");
		expect(stderr).toContain(
			"A wrong --dir reports here, never as an empty corpus.",
		);
	});

	it("refuses a --since with nothing after it", () => {
		const { status, stderr } = run("--dir", corpusDir, "--since");
		expect(status).toBe(2);
		expect(stderr).toContain("--since needs a value");
	});

	it("refuses a --until with nothing after it", () => {
		const { status, stderr } = run("--dir", corpusDir, "--until");
		expect(status).toBe(2);
		expect(stderr).toContain("--until needs a value");
	});

	it("runs clean against an empty corpus and reports it as such", () => {
		const empty = tempDir("ldr-empty-");
		const { status, stdout } = run("--dir", empty);
		expect(status).toBe(0);
		expect(stdout).toContain("whole corpus, no window");
	});

	it("emits parseable JSON under --json", () => {
		const empty = tempDir("ldr-empty-");
		const { status, json } = run("--dir", empty, "--json");
		expect(status).toBe(0);
		const body = json();
		expect(body.corpus.dirs).toEqual([empty]);
		expect(Array.isArray(body.rows)).toBe(true);
	});

	it("carries the skipped-line count through --json — mantahostels#3307", () => {
		const dir = tempDir("ldr-json-skip-");
		writeFileSync(join(dir, "t.jsonl"), "garbage\n");
		const { status, json } = run("--dir", dir, "--json");
		expect(status).toBe(0);
		expect(json().corpus.skipped).toBe(1);
	});

	it("emits the trigger table alone under --triggers, before any needle file is read", () => {
		const { status, json } = run("--triggers");
		expect(status).toBe(0);
		expect(Array.isArray(json())).toBe(true);
	});

	it("refuses a --scope with nothing after it", () => {
		const { status, stderr } = run("--dir", corpusDir, "--scope");
		expect(status).toBe(2);
		expect(stderr).toContain("--scope needs a value");
	});

	it("refuses an unreadable --scope, naming the value, rather than falling back to deny", () => {
		const { status, stderr } = run("--dir", corpusDir, "--scope", "warn");
		expect(status).toBe(2);
		expect(stderr).toContain("--scope warn is not one of");
	});

	it("prices a different population under --scope nondeny than under the default", () => {
		const root = buildFixtureRoot({
			hooks: {
				PreToolUse: [
					{
						matcher: "Bash",
						hooks: [
							{ command: "scripts/denier.sh", if: "Bash(git *)" },
							{ command: "scripts/warner.sh", if: "Bash(npm *)" },
						],
					},
				],
			},
		});
		const base = reportAt(root, []);
		const other = reportAt(root, [], "--scope", "nondeny");
		expect(base.corpus.scope).toBe("deny");
		expect(other.corpus.scope).toBe("nondeny");
		const names = (b: { rows: Row[] }) => b.rows.map((r) => r.guard);
		expect(names(base)).toEqual(["denier.sh"]);
		expect(names(other)).toEqual(["warner.sh"]);
		expect(other.rows.every((r) => r.cannotDeny)).toBe(true);
	});

	it("unions the two under --scope all", () => {
		const empty = tempDir("ldr-scope-all-");
		const n = (args: string[]) =>
			run("--dir", empty, "--json", ...args).json().rows.length;
		expect(n(["--scope", "all"])).toBe(n([]) + n(["--scope", "nondeny"]));
	});
});

describe("WFC_LOST_DENY_ROOT — exit-2 branches (mantahostels#3307)", () => {
	function runWithRoot(root: string, ...args: string[]) {
		return runInProcess(SCRIPT, args, {
			env: { WFC_LOST_DENY_ROOT: root },
		});
	}

	it("exits 2 where the self-plugin's hooks file is absent, naming it", () => {
		const root = tempDir("ldr-root-");
		const { status, stderr } = runWithRoot(root, "--dir", corpusDir);
		expect(status).toBe(2);
		expect(stderr).toContain("self-plugin/hooks/hooks.json cannot be read");
	});

	it("exits 2 off a self-plugin hooks file that is not valid JSON", () => {
		const root = tempDir("ldr-root-");
		writeSelfPlugin(root, "not json");
		const { status, stderr } = runWithRoot(root, "--triggers");
		expect(status).toBe(2);
		expect(stderr).toContain("self-plugin/hooks/hooks.json at");
		expect(stderr).toContain("is not valid JSON");
	});

	it("exits 2 off a guard-fire-needles.json that is not valid JSON", () => {
		const root = tempDir("ldr-root-");
		writeSelfPlugin(root, { hooks: {} });
		mkdirSync(join(root, "scripts"), { recursive: true });
		writeFileSync(join(root, "scripts", "guard-fire-needles.json"), "not json");
		const { status, stderr } = runWithRoot(root, "--dir", corpusDir);
		expect(status).toBe(2);
		expect(stderr).toContain("is not valid JSON");
	});

	it("never reaches needlesRead under --triggers, so a broken needles file there is no fault", () => {
		const root = tempDir("ldr-root-");
		writeSelfPlugin(root, { hooks: {} });
		const { status, stdout } = runWithRoot(root, "--triggers");
		expect(status).toBe(0);
		expect(JSON.parse(stdout)).toEqual([]);
	});
});

describe("skipped malformed lines — mantahostels#3307", () => {
	it("reports a nonzero skip count on a transcript with a malformed line", () => {
		const { corpus, row } = report(["garbage line", callRecord("git status")]);
		expect(corpus.skipped).toBe(1);
		expect(row().population).toBe(1);
	});

	it("reports zero on a transcript with no malformed line", () => {
		expect(report([callRecord("git status")]).corpus.skipped).toBe(0);
	});

	it("skips a line that parses but is no record, keeping the loss before it", () => {
		const { corpus, row } = report([
			buildLostRecord("denier.sh", "tu1", "2026-09-01T00:00:00.000Z"),
			"null",
		]);
		expect(corpus).toMatchObject({ scanned: 1, unreadable: 0, skipped: 1 });
		expect(row().lost).toBe(1);
	});
});
