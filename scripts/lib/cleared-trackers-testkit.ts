import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import {
	buildCard,
	roadmapHtml,
} from "../../.claude/skills/roadmap-edit/scripts/roadmap-fixture.ts";
import {
	LABEL as BAND_LABEL,
	TITLE as BAND_TITLE,
	TOP_TITLE,
} from "../check-band-drift.js";
import {
	LABEL as CYCLE_LABEL,
	TITLE as CYCLE_TITLE,
} from "../report-cycle-review-due.js";
import {
	BUDGET_WORDS,
	LABEL as MAP_LABEL,
	TITLE as MAP_TITLE,
} from "../report-doc-map-budget.js";
import {
	LABEL as MANUAL_LABEL,
	TITLE as MANUAL_TITLE,
} from "../report-manual-staleness.js";
import {
	LABEL as REDSUITE_LABEL,
	TITLE as REDSUITE_TITLE,
} from "../report-red-suite.js";
import {
	LABEL as RETRO_LABEL,
	TITLE as RETRO_TITLE,
} from "../report-retro-due.js";
import {
	LABEL as ROADMAP_LABEL,
	TITLE as ROADMAP_TITLE,
} from "../report-roadmap-ceilings.js";
import {
	bandQuestions,
	topQuestions,
	writeTranscript,
} from "./band-drift-fixture.ts";
import { installGhStubServer } from "./gh-stub.ts";
import { defineTemplate } from "./git-fixture.ts";
import { runInProcess } from "./run-in-process.js";

export const SCRIPT = path.resolve(
	__dirname,
	"..",
	"check-cleared-trackers.js",
);
export const TODAY = "2026-08-28";

export let dir: string;

interface OpenIssue {
	number: number;
	title: string;
	label: string;
}

const ISSUES_FAKE = path.join(__dirname, "gh-issues-fake.js");
const RUNS_FAKE = path.join(__dirname, "gh-runs-fake.js");

const GH_LOG = () => path.join(dir, "gh-calls.log");

interface Sweep {
	runs: {
		databaseId: number;
		headSha: string;
		url: string;
		createdAt: string;
	}[];
	jobs: Record<number, { name: string; conclusion: string }[]>;
}

const HANDLER = `const fs = require("node:fs");
const path = require("node:path");
const { answerIssuesRead } = require(${JSON.stringify(ISSUES_FAKE)});
const { answerRunsRead } = require(${JSON.stringify(RUNS_FAKE)});
const at = (name) => path.join(env.GH_STUB_DIR, name);
const open = JSON.parse(fs.readFileSync(at("issues.json"), "utf8"));
const sweep = JSON.parse(fs.readFileSync(at("sweep.json"), "utf8"));
fs.appendFileSync(at("gh-calls.log"), argv.join(" ") + "\\n");
const issues = answerIssuesRead(
  argv,
  open.map((i) => ({ number: i.number, title: i.title, labels: [i.label] })),
);
if (issues !== null) {
  out(issues);
  exit(0);
}
const runs = sweep && answerRunsRead(argv, { "scheduled-checks.yml": sweep.runs });
if (runs) {
  out(runs);
  exit(0);
}
if (argv[0] === "run" && argv[1] === "view" && sweep) {
  const jobs = sweep.jobs[Number(argv[2])] || [];
  out(JSON.stringify(jobs));
  exit(0);
}
err("gh: this stub does not serve: " + argv.join(" ") + "\\n");
exit(1);
`;

const serveGh = installGhStubServer(HANDLER);

const stubGh = (open: OpenIssue[], sweep: Sweep | null = null) => {
	fs.writeFileSync(path.join(dir, "issues.json"), JSON.stringify(open));
	fs.writeFileSync(path.join(dir, "sweep.json"), JSON.stringify(sweep));
	return serveGh(dir);
};

export const ghCalls = () =>
	fs.existsSync(GH_LOG())
		? fs.readFileSync(GH_LOG(), "utf8").trim().split("\n").filter(Boolean)
		: [];

const cycleLog = (end: string) =>
	`# Cycle log\n\n## Cycle 1 — 2026-08-27 → ${end}\n\n**Status:** open\n\nBody.\n`;

const docMap = (words: number) =>
	`# Doc map\n\n## Section A\n\nx\n\n## Section B\n\n${"word ".repeat(Math.round(words))}\n\n## Section C\n\nx\n`;

export const RAN_MARKER = () => path.join(dir, "freshness-ran");
const FRESHNESS_STUB = () => path.join(dir, "scripts/manual-freshness-stub.js");

const freshnessStub = (exit: number, say = "manual report line") =>
	[
		'module.exports = { SPEC: { name: "manual-freshness", usage: "stub", valueFlags: [], run(ctx) {',
		`  require("node:fs").writeFileSync(${JSON.stringify(RAN_MARKER())}, "");`,
		`  if (${exit} === 1) { ctx.fail("FRESHNESS", ${JSON.stringify(say)}); ctx.say(${JSON.stringify(say)}); }`,
		`  if (${exit} === 2) ctx.broken(${JSON.stringify(say)});`,
		"} } };",
	].join("\n");

const sweepRepo = defineTemplate((at) => {
	fs.mkdirSync(path.join(at, "docs"), { recursive: true });
	fs.mkdirSync(path.join(at, "scripts"), { recursive: true });
	const sweepFile = ".github/workflows/scheduled-checks.yml";
	fs.mkdirSync(path.join(at, path.dirname(sweepFile)), { recursive: true });
	fs.writeFileSync(path.join(at, sweepFile), "name: scheduled-checks\n");
	execFileSync("git", ["init", "-q", "."], { cwd: at });
	execFileSync("git", ["add", "--", sweepFile], { cwd: at });
});

export const fixture = ({
	cycleEnd = "2026-11-29",
	mapWords = BUDGET_WORDS * 1.2,
	freshnessExit = 1,
	noSectionB = false,
	noCycleLog = false,
	cycleLogPath = "",
} = {}) => {
	if (cycleLogPath) {
		fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
		fs.writeFileSync(
			path.join(dir, ".claude/workflow-core.json"),
			JSON.stringify({ cycleLogPath }),
		);
	}
	const logFile = path.join(dir, cycleLogPath || "docs/cycle-log.md");
	if (!noCycleLog) {
		fs.mkdirSync(path.dirname(logFile), { recursive: true });
		fs.writeFileSync(logFile, cycleLog(cycleEnd));
	}
	fs.writeFileSync(
		path.join(dir, "docs/doc-map.md"),
		noSectionB ? "# Doc map\n\n## Section A\n\nx\n" : docMap(mapWords),
	);
	fs.writeFileSync(FRESHNESS_STUB(), freshnessStub(freshnessExit));
};

export const run = (
	open: OpenIssue[],
	args: string[] = [],
	sweep: Sweep | null = null,
) => {
	const gh = stubGh(open, sweep);
	const r = runInProcess(SCRIPT, args, {
		cwd: dir,
		env: {
			...process.env,
			...gh.env,
			CYCLE_TODAY: TODAY,
			RETRO_TODAY: TODAY,
			WFC_MANUAL_FRESHNESS_MODULE: FRESHNESS_STUB(),
			CLAUDE_PROJECT_DIR: dir,
			CLAUDE_CONFIG_DIR: SEAT(),
			WFC_CLAUDE_CONFIG_A: SEAT(),
			WFC_CLAUDE_CONFIG_B: SEAT(),
			WFC_CLAUDE_CONFIG_C: SEAT(),
		},
	});
	return { ...r, out: `${r.stdout}${r.stderr}` };
};

export const CYCLE_ISSUE = {
	number: 1205,
	title: CYCLE_TITLE,
	label: CYCLE_LABEL,
};
export const MANUAL_ISSUE = {
	number: 1700,
	title: MANUAL_TITLE,
	label: MANUAL_LABEL,
};
export const MAP_ISSUE = { number: 1079, title: MAP_TITLE, label: MAP_LABEL };
export const ROADMAP_ISSUE = {
	number: 3334,
	title: ROADMAP_TITLE,
	label: ROADMAP_LABEL,
};

export const writeRoadmap = (cards: Parameters<typeof buildCard>[0][]) =>
	fs.writeFileSync(
		path.join(dir, "docs/reference-roadmap.html"),
		roadmapHtml(cards.map((c) => buildCard(c))),
	);
export const REDSUITE_ISSUE = {
	number: 2299,
	title: REDSUITE_TITLE,
	label: REDSUITE_LABEL,
};

export const RETRO_ISSUE = {
	number: 1001,
	title: RETRO_TITLE,
	label: RETRO_LABEL,
};

export const writeRetro = (date: string) => {
	fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
	fs.writeFileSync(
		path.join(dir, ".claude/workflow-core.json"),
		JSON.stringify({ retro: { weeklyCount: 3 } }),
	);
	fs.mkdirSync(path.join(dir, "docs/data"), { recursive: true });
	fs.writeFileSync(
		path.join(dir, "docs/data/retro-runs.jsonl"),
		`${JSON.stringify({ date, mode: "weekly" })}\n`,
	);
};
export const BAND_ISSUE = { number: 490, title: BAND_TITLE, label: BAND_LABEL };
export const TOP_ISSUE = { number: 2329, title: TOP_TITLE, label: BAND_LABEL };
const SEAT = () => path.join(dir, "seat");

export const writeBandCorpus = (n: number, overlapping: number) =>
	writeTranscript(
		path.join(SEAT(), "projects", "-p"),
		bandQuestions(n, overlapping),
	);

export const writeTopCorpus = (n: number, atLine: number) =>
	writeTranscript(path.join(SEAT(), "projects", "-p"), topQuestions(n, atLine));

export const buildSweepFixture = (
	conclusion: "failure" | "success",
): Sweep => ({
	runs: [
		{
			databaseId: 9001,
			headSha: "abc1234",
			url: "https://example.test/runs/9001",
			createdAt: "2026-08-31T13:06:00Z",
		},
	],
	jobs: { 9001: [{ name: "Full suite", conclusion }] },
});

export function installSweepRepo() {
	beforeEach(() => {
		dir = sweepRepo.instantiate(
			fs.mkdtempSync(path.join(os.tmpdir(), "cleared-trackers-")),
		);
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
}
