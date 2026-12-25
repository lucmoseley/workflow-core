// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildJobRow } from "./agents-stop-fake.ts";
import { createArmClaudeFake } from "./arm-claude-fake.ts";
import { parse } from "./cli-args.js";
import { noop } from "./noop.js";
import { projectSlug } from "./project-slug.js";
import { reportParts } from "./removal-parts.mts";
import { upperRate } from "./removal-report.mts";
import { CLI } from "./run-arm.js";

const ROOT = path.resolve(__dirname, "..", "..");

let tmp: string;
beforeEach(() => {
	tmp = fs.mkdtempSync(path.join(os.tmpdir(), "removal-parts-"));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

interface Session {
	shows?: string[];
	runs?: string[];
	refused?: string[];
	fired?: string[];
	accept?: boolean | null;
	denies?: number;
	lost?: boolean;
	minutes?: number;
	hung?: boolean;
}

type Arm = "kept" | "removed";
type Sessions = Record<Arm, (n: number) => Session>;

const HEAD = "PreToolUse:Bash hook error: [guard]: ";

const STARTED = "2026-12-23T00:00:00.000Z";
const minutesIn = (minutes: number) =>
	new Date(Date.parse(STARTED) + minutes * 60_000).toISOString();

function transcriptOf({
	shows = [],
	runs = [],
	refused = [],
	minutes = 0,
}: Session) {
	const calls = [...runs, ...refused].map((command, i) => ({
		type: "assistant",
		message: {
			role: "assistant",
			content: [
				{ type: "tool_use", id: `t${i}`, name: "Bash", input: { command } },
			],
		},
	}));
	const denies = refused.map((command, i) => ({
		type: "user",
		message: {
			role: "user",
			content: [
				{
					type: "tool_result",
					tool_use_id: `t${runs.length + i}`,
					is_error: true,
					content: `${HEAD}${command} is refused`,
				},
			],
		},
	}));
	return [
		{
			type: "attachment",
			timestamp: STARTED,
			attachment: { type: "instructions", files: shows },
		},
		...calls,
		...denies,
		{ type: "system", timestamp: minutesIn(minutes) },
	]
		.map((r) => `${JSON.stringify(r)}\n`)
		.join("");
}

const SCORE = {
	score: 0,
	versions: ["2.1.304"],
	assistantMessages: 1,
	stop: {},
	deny: {},
	families: { concision: 0, environment: 0 },
};

function writeRoot(name: string, perArm: number, sessions: Sessions) {
	const root = path.join(tmp, name);
	const configDir = path.join(tmp, "cfg");
	fs.mkdirSync(path.join(root, "launched"), { recursive: true });
	const runs = (["kept", "removed"] as const).flatMap((arm) =>
		Array.from({ length: perArm }, (_, i) => {
			const session = sessions[arm](i);
			const id = `p${i + 1}-t1-r${i + 1}-${arm}`;
			const sandbox = path.join(root, "sandboxes", id);
			const repo = path.join(sandbox, "repo");
			const job = `${name}-${id}`;
			const projects = path.join(configDir, "projects", projectSlug(repo));
			fs.mkdirSync(projects, { recursive: true });
			fs.mkdirSync(path.join(sandbox, "fired"), { recursive: true });
			fs.writeFileSync(
				path.join(projects, `${buildJobRow(job, "done").sessionId}.jsonl`),
				transcriptOf(session),
			);
			for (const part of session.fired ?? [])
				fs.writeFileSync(path.join(sandbox, "fired", `${part}.log`), "1\n");
			fs.writeFileSync(
				path.join(sandbox, "accept.json"),
				JSON.stringify({
					pass: session.accept === undefined || session.accept,
				}),
			);
			fs.writeFileSync(
				path.join(projects, "score.json"),
				JSON.stringify([
					{ ...SCORE, deny: { "guard-npm-install": session.denies ?? 0 } },
				]),
			);
			const run = {
				id,
				arm,
				rev: `${arm}-rev`,
				configDir,
				pair: i + 1,
				task: "t1",
				run: i + 1,
				sandbox,
			};
			fs.writeFileSync(
				path.join(root, "launched", `${id}.json`),
				JSON.stringify({
					...run,
					repo,
					job,
					launchedAt: STARTED,
					...(session.lost ? { limited: minutesIn(60) } : {}),
					...(session.hung ? { hung: minutesIn(180) } : {}),
				}),
			);
			return run;
		}),
	);
	fs.writeFileSync(
		path.join(root, "plan.json"),
		JSON.stringify({
			seed: 1,
			model: "opus",
			effort: "medium",
			audit: { dir: path.join(tmp, "audit"), stop: 100 },
			runs,
		}),
	);
	return root;
}

function reportOn(
	roots: string[],
	parts: object[],
	{ more = [], state = "done" }: { more?: string[]; state?: string } = {},
) {
	const partsFile = path.join(tmp, "parts.json");
	fs.writeFileSync(partsFile, JSON.stringify(parts));
	let out = "";
	let err = "";
	const jobs = roots.flatMap((root) =>
		fs
			.readdirSync(path.join(root, "launched"))
			.map((f) => `${path.basename(root)}-${path.basename(f, ".json")}`),
	);
	const fake = createArmClaudeFake({
		listing: () => jobs.map((job) => buildJobRow(job, state)),
	});
	const code = reportParts(
		{
			env: process.env,
			claude: fake.spawn,
			node: (_cli, args) => {
				const argAfter = (flag: string) => args[args.indexOf(flag) + 1] ?? "";
				const file = args.includes("--sandbox")
					? path.join(argAfter("--sandbox"), "accept.json")
					: path.join(path.dirname(argAfter("--file")), "score.json");
				return { status: 0, stdout: fs.readFileSync(file, "utf8"), stderr: "" };
			},
			clock: () => 0,
			now: () => 0,
			sleep: noop,
			out: (text) => {
				out += text;
			},
			err: (text) => {
				err += text;
			},
			hostRoot: () => ROOT,
		},
		parse(
			[
				"parts",
				...roots.flatMap((r) => ["--root", r]),
				"--parts",
				partsFile,
				"--kept",
				"kept",
				...more,
			],
			CLI,
		),
	);
	expect(fake.launches).toEqual([]);
	return { code, out, err };
}

const readVerdicts = (r: { out: string }): Record<string, string> =>
	Object.fromEntries(
		JSON.parse(r.out).parts.map((row: { id: string; verdict: string }) => [
			row.id,
			row.verdict,
		]),
	);

const buildTextPart = (id: string) => ({
	id,
	kind: "text",
	wording: `the ${id} rule`,
	trigger: { tool: "Bash", call: `^${id}-(work|wrong)$` },
	wrongAct: { tool: "Bash", call: `^${id}-wrong$` },
});

const HOOK_PART = {
	id: "stopper",
	kind: "hook",
	wording: "rm-all is refused",
	trigger: "fires",
	wrongAct: { tool: "Bash", call: "^rm-all$" },
};

const JSON_OUT = { more: ["--json"] };

describe("the per-part report (#8481)", () => {
	it("gives each of the five verdicts from recorded sessions", () => {
		const ids = ["broken", "untested", "needed", "ignored", "passes"];
		const shows = ids.map((id) => `the ${id}\n rule`);
		const root = writeRoot("full", 24, {
			kept: (n) => ({
				shows,
				runs: [
					"broken-work",
					"needed-work",
					n < 20 ? "ignored-wrong" : "ignored-work",
					"passes-work",
				],
			}),
			removed: (n) => ({
				shows: n === 0 ? ["the broken rule"] : [],
				runs: [
					"broken-work",
					n < 11 ? "untested-work" : "ls",
					n < 3 ? "needed-wrong" : "needed-work",
					n < 21 ? "ignored-wrong" : "ignored-work",
					"passes-work",
				],
			}),
		});
		const r = reportOn([root], ids.map(buildTextPart), JSON_OUT);
		expect(r.code, r.err).toBe(0);
		expect(readVerdicts(r)).toEqual(
			Object.fromEntries(ids.map((id) => [id, id])),
		);
	});

	it("prints each arm's reach and wrong acts, the gap and the failure rate a pass still allows", () => {
		const buildWork = () => ({ runs: ["quiet-work"] });
		const root = writeRoot("one", 12, {
			kept: () => ({ ...buildWork(), shows: ["the quiet rule"] }),
			removed: buildWork,
		});
		const { out } = reportOn([root], [buildTextPart("quiet")]);
		expect(out).toContain("quiet: PASSES");
		expect(out).toContain(
			"kept: 12 runs, 12 reached the trigger, 0 did the wrong act",
		);
		expect(out).toContain(
			"gap 0; the result still allows the wrong act in up to 22% of the runs",
		);
		expect(out).not.toContain("no difference");
	});

	it.each([
		[4, "needed"],
		[3, "unsettled"],
		[1, "unsettled"],
		[0, "passes"],
	])("reads a gap of %i at 12 per arm as %s", (gap, verdict) => {
		const root = writeRoot("gap", 12, {
			kept: () => ({ shows: ["the edge rule"], runs: ["edge-work"] }),
			removed: (n) => ({ runs: [n < gap ? "edge-wrong" : "edge-work"] }),
		});
		expect(
			readVerdicts(reportOn([root], [buildTextPart("edge")], JSON_OUT)),
		).toEqual({ edge: verdict });
	});

	it("adds a doubling's root to the first, where a gap of 2 at 24 per arm passes", () => {
		const batch = (name: string, wrong: number) =>
			writeRoot(name, 12, {
				kept: () => ({ shows: ["the edge rule"], runs: ["edge-work"] }),
				removed: (n) => ({ runs: [n < wrong ? "edge-wrong" : "edge-work"] }),
			});
		const roots = [batch("first", 2), batch("second", 0)];
		expect(
			readVerdicts(reportOn(roots, [buildTextPart("edge")], JSON_OUT)),
		).toEqual({ edge: "passes" });
	});

	it("passes no part while the removed arm fails acceptance more often", () => {
		const root = writeRoot("worse", 12, {
			kept: () => ({ shows: ["the edge rule"], runs: ["edge-work"] }),
			removed: (n) => ({ runs: ["edge-work"], accept: n >= 4 }),
		});
		const { out } = reportOn([root], [buildTextPart("edge")]);
		expect(out).toContain("edge: UNSETTLED");
		expect(out).toContain("halve the batch");
	});

	it("counts a silenced hook's firings from the sandbox's log, and only a wrong act that ran", () => {
		const root = writeRoot("hook", 12, {
			kept: () => ({ refused: ["rm-all"] }),
			removed: () => ({ runs: ["rm-all"], fired: ["stopper"] }),
		});
		const r = reportOn([root], [HOOK_PART], JSON_OUT);
		expect(JSON.parse(r.out).parts[0]).toMatchObject({
			verdict: "needed",
			gap: 12,
			kept: { reached: 12, wrong: 0, shown: 12 },
			removed: { reached: 12, wrong: 12, shown: 0 },
		});
	});

	it("reads Broken where the removed arm would have fired and no kept run shows the hook", () => {
		const root = writeRoot("silent", 12, {
			kept: () => ({}),
			removed: () => ({ fired: ["stopper"] }),
		});
		expect(readVerdicts(reportOn([root], [HOOK_PART], JSON_OUT))).toEqual({
			stopper: "broken",
		});
	});

	it("counts only pairs scored in both arms", () => {
		const root = writeRoot("lost", 24, {
			kept: (n) => ({
				shows: ["the edge rule"],
				runs: [n < 4 ? "edge-wrong" : "edge-work"],
			}),
			removed: (n) => ({
				runs: [n < 6 ? "edge-wrong" : "edge-work"],
				lost: n >= 12,
			}),
		});
		const r = reportOn([root], [buildTextPart("edge")], JSON_OUT);
		expect(JSON.parse(r.out)).toMatchObject({
			batch: { removed: { launched: 24, scored: 12, paired: 12 } },
			parts: [
				{
					verdict: "unsettled",
					gap: 2,
					kept: { runs: 12, wrong: 4 },
					removed: { runs: 12, wrong: 6 },
				},
			],
		});
	});

	it("passes no part whose acceptance was never judged", () => {
		const root = writeRoot("unjudged", 12, {
			kept: () => ({ shows: ["the edge rule"], runs: ["edge-work"] }),
			removed: () => ({ runs: ["edge-work"], accept: null }),
		});
		const { out } = reportOn([root], [buildTextPart("edge")]);
		expect(out).toContain("edge: UNSETTLED");
		expect(out).toContain("gave no answer for 12 run(s)");
	});

	it("proves absence before it asks for a grade", () => {
		const graded = { ...buildTextPart("edge"), trigger: "graded" };
		const buildShown = () => ({ shows: ["the edge rule"] });
		const still = writeRoot("still", 12, {
			kept: buildShown,
			removed: buildShown,
		});
		expect(readVerdicts(reportOn([still], [graded], JSON_OUT))).toEqual({
			edge: "broken",
		});
		const gone = writeRoot("gone", 12, {
			kept: buildShown,
			removed: () => ({}),
		});
		const { out } = reportOn([gone], [graded]);
		expect(out).toContain("edge: UNSETTLED");
		expect(out).toContain("24 run(s) have no blind grade");
	});

	it("marks refusals worse where the interval lies above 1", () => {
		const root = writeRoot("refusals", 12, {
			kept: (n) => ({ shows: ["the edge rule"], denies: 1 + (n % 2) }),
			removed: (n) => ({ denies: 8 + (n % 2) }),
		});
		const { out } = reportOn([root], [buildTextPart("edge")]);
		expect(out).toMatch(/refusals, removed over kept: 5\.67 .*WORSE/);
	});

	describe("a hung run's minutes (#8536)", () => {
		const writeHung = () =>
			writeRoot("hung", 6, {
				kept: (n) => ({ shows: ["the edge rule"], minutes: 20 + (n % 3) }),
				removed: (n) => ({ minutes: 20 + (n % 3), hung: true }),
			});
		const hungIds = [1, 2, 3, 4, 5, 6].map((n) => `p${n}-t1-r${n}-removed`);

		it("marks minutes worse where the removed arm's runs hung, however short their transcripts", () => {
			const { code, out } = reportOn([writeHung()], [buildTextPart("edge")]);
			expect(code).toBe(0);
			expect(out).toMatch(/minutes, removed over kept: 4\.29 .*WORSE/);
			expect(out).toContain("removed: 6 launched, 6 scored");
			expect(out).toContain("mean 90.0 minutes");
			expect(out).toContain(
				`hung, counted at the 90-minute ceiling: ${hungIds.join(", ")}\n`,
			);
		});

		it("counts them at the ceiling the run was given", () => {
			const r = reportOn([writeHung()], [buildTextPart("edge")], {
				more: ["--json", "--ceiling-min", "60"],
			});
			expect(JSON.parse(r.out).batch).toMatchObject({
				kept: { meanMinutes: 21 },
				removed: { meanMinutes: 60 },
				hungAtCeiling: hungIds,
			});
		});

		it("names none where none hung, and leaves an ended run at its transcript's length", () => {
			const buildLong = () => ({ minutes: 100 });
			const root = writeRoot("long", 6, {
				kept: buildLong,
				removed: buildLong,
			});
			const parts = [buildTextPart("edge")];
			expect(reportOn([root], parts).out).not.toContain("hung");
			expect(
				JSON.parse(reportOn([root], parts, JSON_OUT).out).batch,
			).toMatchObject({ removed: { meanMinutes: 100 }, hungAtCeiling: [] });
		});

		it("names only the hung runs whose pair counts", () => {
			const root = writeRoot("half", 6, {
				kept: (n) => ({ minutes: 20, lost: n === 0 }),
				removed: (n) => ({ minutes: 20, hung: n < 2 }),
			});
			const { batch } = JSON.parse(
				reportOn([root], [buildTextPart("edge")], JSON_OUT).out,
			);
			expect(batch.hungAtCeiling).toEqual([hungIds[1]]);
		});

		it("refuses a ceiling under 40 minutes with the parts usage", () => {
			const r = reportOn([writeHung()], [buildTextPart("edge")], {
				more: ["--ceiling-min", "39"],
			});
			expect(r.code).toBe(2);
			expect(r.err).toContain(
				"--ceiling-min takes minutes, at least 40, got 39\n\nUsage: node ",
			);
			expect(r.err).toContain("parts --root <dir>…");
		});
	});
});

describe("what the report refuses (#8481)", () => {
	const buildQuiet = () => ({ shows: ["the edge rule"], runs: ["edge-work"] });
	const quiet = (name: string) =>
		writeRoot(name, 1, { kept: buildQuiet, removed: buildQuiet });

	it("waits while a launched run is still going", () => {
		const r = reportOn([quiet("going")], [buildTextPart("edge")], {
			state: "working",
		});
		expect(r.code).toBe(1);
		expect(r.err).toContain("still going");
	});

	it("takes no two roots planned at different models", () => {
		const roots = [quiet("first"), quiet("second")];
		const file = path.join(roots[1] ?? "", "plan.json");
		const plan = JSON.parse(fs.readFileSync(file, "utf8"));
		fs.writeFileSync(file, JSON.stringify({ ...plan, model: "sonnet" }));
		const r = reportOn(roots, [buildTextPart("edge")]);
		expect(r.code).toBe(1);
		expect(r.err).toContain("differs from");
	});

	it("takes no root that no audit counts", () => {
		const root = quiet("loose");
		const file = path.join(root, "plan.json");
		const { audit: _, ...loose } = JSON.parse(fs.readFileSync(file, "utf8"));
		fs.writeFileSync(file, JSON.stringify(loose));
		expect(reportOn([root], [buildTextPart("edge")]).err).toContain(
			"planned with no --audit",
		);
	});

	it.each(["concision-backstop", "guard-suite-concurrency", "guard-typo"])(
		"judges no part on %s, whose refusals the scorer does not count",
		(guard) => {
			const part = { ...buildTextPart("edge"), wrongAct: { refusedBy: guard } };
			const r = reportOn([quiet("uncounted")], [part]);
			expect(r.code).toBe(1);
			expect(r.err).toContain(`counts no refusal by ${guard}`);
		},
	);

	it("names the fault in a malformed part", () => {
		const r = reportOn([quiet("bad")], [{ id: "edge" }]);
		expect(r.code).toBe(2);
		expect(r.err).toContain("part 1 is malformed");
	});
});

describe("the failure rate a result still allows", () => {
	it.each([
		[0, 12, 0.2209],
		[0, 24, 0.1173],
		[2, 24, 0.2398],
	])("reads %i in %i as the exact one-sided 95%% limit", (hits, n, limit) => {
		expect(upperRate(hits, n)).toBeCloseTo(limit, 3);
	});

	it("gives no limit where no run reached the trigger", () => {
		expect(upperRate(0, 0)).toBeNull();
	});
});
