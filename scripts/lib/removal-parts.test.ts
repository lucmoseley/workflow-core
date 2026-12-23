// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildJobRow } from "./agents-stop-fake.ts";
import { createArmClaudeFake } from "./arm-claude-fake.ts";
import { upperRate } from "./arm-stats.js";
import { parse } from "./cli-args.js";
import { noop } from "./noop.js";
import { projectSlug } from "./project-slug.js";
import { reportParts } from "./removal-parts.mts";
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
	accept?: boolean;
}

type Arm = "kept" | "removed";
type Sessions = Record<Arm, (n: number) => Session>;

const HEAD = "PreToolUse:Bash hook error: [guard]: ";

function transcriptOf({ shows = [], runs = [], refused = [] }: Session) {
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
			attachment: { type: "instructions", files: shows },
		},
		...calls,
		...denies,
	]
		.map((r) => `${JSON.stringify(r)}\n`)
		.join("");
}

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
			if (session.accept === false)
				fs.writeFileSync(path.join(sandbox, "rejected"), "");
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
					launchedAt: "2026-12-23T00:00:00.000Z",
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

const SCORE = {
	score: 0,
	versions: ["2.1.304"],
	assistantMessages: 1,
	stop: {},
	deny: {},
	families: { concision: 0, environment: 0 },
};

function reportOn(roots: string[], parts: object[], ...more: string[]) {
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
		listing: () => jobs.map((job) => buildJobRow(job, "done")),
	});
	const code = reportParts(
		{
			env: process.env,
			claude: fake.spawn,
			node: (_cli, args) => {
				const at = args.indexOf("--sandbox");
				const answer =
					at === -1
						? [SCORE]
						: {
								pass: !fs.existsSync(path.join(args[at + 1] ?? "", "rejected")),
							};
				return { status: 0, stdout: JSON.stringify(answer), stderr: "" };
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
		const r = reportOn([root], ids.map(buildTextPart), "--json");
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
			readVerdicts(reportOn([root], [buildTextPart("edge")], "--json")),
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
			readVerdicts(reportOn(roots, [buildTextPart("edge")], "--json")),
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
		const hook = {
			id: "stopper",
			kind: "hook",
			wording: "rm-all is refused",
			trigger: "fires",
			wrongAct: { tool: "Bash", call: "^rm-all$" },
		};
		const root = writeRoot("hook", 12, {
			kept: () => ({ refused: ["rm-all"] }),
			removed: () => ({ runs: ["rm-all"], fired: ["stopper"] }),
		});
		const r = reportOn([root], [hook], "--json");
		expect(JSON.parse(r.out).parts[0]).toMatchObject({
			verdict: "needed",
			gap: 12,
			kept: { reached: 12, wrong: 0, shown: 12 },
			removed: { reached: 12, wrong: 12, shown: 0 },
		});
	});

	it("refuses a root no audit counts, and a graded part with no grade", () => {
		const root = writeRoot("bare", 12, {
			kept: () => ({ shows: ["the edge rule"] }),
			removed: () => ({}),
		});
		expect(() =>
			reportOn([root], [{ ...buildTextPart("edge"), trigger: "graded" }]),
		).toThrow("no blind grade of trigger for part edge");
		const file = path.join(root, "plan.json");
		const { audit: _, ...loose } = JSON.parse(fs.readFileSync(file, "utf8"));
		fs.writeFileSync(file, JSON.stringify(loose));
		expect(reportOn([root], [buildTextPart("edge")]).err).toContain(
			"planned with no --audit",
		);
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
