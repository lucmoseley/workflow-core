import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect } from "vitest";
import { installGhStubServer } from "./gh-stub.ts";
import { initGitRepo } from "./git-fixture.ts";
import { fakeIssueBody } from "./issue-body-testkit.ts";
import { writeStubChecker } from "./repo-check-launch-fake.js";
import { REPO_CHECKS } from "./repo-checks-registry.js";
import { runInProcess } from "./run-in-process.js";

const SCRIPT = path.join(__dirname, "..", "repo-checks.js");
const IN_PROCESS = path.join(__dirname, "fixtures/repo-checks-in-process.js");
export const STAMP = ".repo-checks-read";
export const LOCK = ".repo-checks-read.lock";
export const RESULT = ".repo-checks.json";
export const NOW = "2026-10-13T06:00:00Z";
export const ROADMAP_ONLY = { contract: 1, founder: "F", modules: ["roadmap"] };
export const ALL = {
	contract: 1,
	founder: "F",
	tracker: "o/r",
	modules: ["roadmap", "governance"],
	retro: { weeklyCount: 2 },
};
const ALL_INPUTS = [
	"docs/doc-map.md",
	"docs/machinery-superseded.json",
	"scripts/instruction-surface-anchors.json",
	".github/workflows/ci.yml",
];

interface Stub {
	envelope?: object | null;
	onRescan?: object;
	exit?: number;
	sleepMs?: number;
	stderr?: string;
}

export const buildOkEnvelope = (id: string) => ({
	checker: id,
	outcome: "OK",
	exit: 0,
	count: 0,
	keys: [],
	noun: "finding(s)",
	summary: "OK: nothing found.",
});

export const buildFindings = (
	id: string,
	keys: string[],
	outcome = "FAIL",
) => ({
	envelope: {
		...buildOkEnvelope(id),
		outcome: keys.length > 0 ? outcome : "OK",
		count: keys.length,
		keys,
	},
});

const GH_HANDLER = `const fs = require("node:fs");
const path = require("node:path");
const dir = env.GH_STUB_DIR;
const issues = path.join(dir, "issues.json");
const bodyFile = path.join(dir, "body.txt");
const a = argv;
fs.appendFileSync(path.join(dir, "gh.log"), a.join(" ") + "\\n");
if (fs.existsSync(path.join(dir, "gh-fails"))) { err("HTTP 502: Bad Gateway\\n"); exit(1); }
const rows = fs.existsSync(issues) ? JSON.parse(fs.readFileSync(issues, "utf8")) : [];
const flag = (f) => a[a.indexOf(f) + 1];
if (a[1] === "list") out(JSON.stringify(rows.filter((r) => (!a.includes("--label") || r.labels.some((l) => l.name === flag("--label"))) && (flag("--state") !== "open" || !r.closedAt))));
else if (a[1] === "view") out(fs.readFileSync(bodyFile, "utf8"));
else if (a[1] === "create") {
  const number = rows.length + 1;
  const labels = a.flatMap((x, i) => (a[i - 1] === "--label" ? [{ name: x }] : []));
  rows.push({ number, title: flag("--title"), labels, closedAt: null, createdAt: "2026-10-13T06:00:00Z" });
  fs.writeFileSync(issues, JSON.stringify(rows));
  fs.writeFileSync(bodyFile, flag("--body"));
  out("https://github.com/o/r/issues/" + number + "\\n");
}
`;
const stubGh = installGhStubServer(GH_HANDLER);

export const temps: string[] = [];
afterEach(() => {
	for (const t of temps.splice(0))
		fs.rmSync(t, { recursive: true, force: true });
});

export function fixture(
	opts: {
		config?: Record<string, unknown>;
		inputs?: string[];
		stubs?: Record<string, Stub>;
		core?: boolean;
		tracked?: string[];
	} = {},
) {
	const base = fs.mkdtempSync(path.join(os.tmpdir(), "repo-checks-"));
	temps.push(base);
	const root = path.join(base, "repo");
	const hooks = path.join(base, "hooks");
	fs.mkdirSync(hooks);
	initGitRepo(root, hooks);
	fs.mkdirSync(path.join(root, ".claude"));
	fs.writeFileSync(
		path.join(root, ".claude", "workflow-core.json"),
		JSON.stringify(opts.config ?? ROADMAP_ONLY),
	);
	for (const input of opts.inputs ?? (opts.config === ALL ? ALL_INPUTS : [])) {
		fs.mkdirSync(path.dirname(path.join(root, input)), { recursive: true });
		fs.writeFileSync(path.join(root, input), "{}\n");
	}
	for (const rel of opts.tracked ?? []) {
		fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
		fs.writeFileSync(path.join(root, rel), "name: x\n");
		execFileSync("git", ["add", "--", rel], { cwd: root });
	}
	if (opts.core ?? opts.config === ALL) {
		fs.mkdirSync(path.join(root, ".claude-plugin"));
		fs.writeFileSync(
			path.join(root, ".claude-plugin", "plugin.json"),
			JSON.stringify({ name: "workflow-core" }),
		);
	}

	const launches = path.join(base, "launches.log");
	const scripts = path.join(base, "core", "scripts");
	fs.mkdirSync(scripts, { recursive: true });
	const restub = (id: string, stub: Stub) => {
		const entry = REPO_CHECKS.find((e) => e.id === id);
		if (!entry) throw new Error(`no registry entry ${id}`);
		const json = entry.kind === "check";
		const envelope =
			stub.envelope === undefined && json
				? buildOkEnvelope(entry.id)
				: stub.envelope;
		writeStubChecker(path.join(scripts, entry.script), {
			...stub,
			id: entry.id,
			launches,
			envelope,
		});
	};
	for (const { id } of REPO_CHECKS) restub(id, opts.stubs?.[id] ?? {});

	const ghLog = path.join(base, "gh.log");
	const issues = path.join(base, "issues.json");
	const ghFails = path.join(base, "gh-fails");
	const issueBody = fakeIssueBody(base);
	const { gh } = stubGh(base);
	const common = path.join(root, ".git");
	return {
		base,
		root,
		common,
		core: path.join(base, "core"),
		restub,
		gh,
		ghLog,
		ghFails,
		issueBody,
		ghCalls: (): string[] =>
			fs.existsSync(ghLog)
				? fs.readFileSync(ghLog, "utf8").split("\n").filter(Boolean)
				: [],
		issues: (): {
			number: number;
			title: string;
			labels: { name: string }[];
		}[] =>
			fs.existsSync(issues) ? JSON.parse(fs.readFileSync(issues, "utf8")) : [],
		issuesFile: issues,
		config: path.join(base, "config"),
		launched: (): string[][] =>
			fs.existsSync(launches)
				? fs
						.readFileSync(launches, "utf8")
						.split("\n")
						.filter(Boolean)
						.map((l) => JSON.parse(l))
				: [],
		result: () =>
			JSON.parse(fs.readFileSync(path.join(common, RESULT), "utf8")),
	};
}
export type Fixture = ReturnType<typeof fixture>;

export function fixtureEnv(
	f: Fixture,
	dir: string,
	env: Record<string, string>,
) {
	const { WFC_MODULES: _, ...inherited } = process.env;
	return {
		...inherited,
		CLAUDE_PROJECT_DIR: dir,
		CLAUDE_CONFIG_DIR: f.config,
		WFC_CLAUDE_CONFIG_A: f.config,
		WFC_CLAUDE_CONFIG_B: f.config,
		WFC_CLAUDE_CONFIG_C: f.config,
		...env,
	};
}

export function run(
	f: Fixture,
	{
		dir = f.root,
		env = {},
		launch = "in-process",
	}: {
		dir?: string;
		env?: Record<string, string>;
		launch?: "in-process" | "spawned";
	} = {},
) {
	return runInProcess(launch === "spawned" ? SCRIPT : IN_PROCESS, [], {
		cwd: dir,
		env: fixtureEnv(f, dir, {
			WFC_SCRIPT_ROOT: f.core,
			WFC_GH: f.gh,
			WFC_ISSUE_BODY: f.issueBody.script,
			WFC_NOW: NOW,
			...env,
		}),
	});
}

export const job = (f: Fixture, id: string) =>
	f.result().jobs.find((j: { job: string }) => j.job === id);
export const ids = (launched: string[][]) => launched.map(([id]) => id);
export const ROADMAP_IDS = [
	"digest-version",
	"digest-render",
	"roadmap-valid",
	"roadmap-ceilings",
];

export const STANDING_TITLE = "Repo checks: standing findings";
export const TRACKED = { ...ROADMAP_ONLY, tracker: "o/r" };
export const BROKEN_STUB = {
	envelope: { ...buildOkEnvelope("x"), outcome: "BROKEN" },
};
const day = (n: number) =>
	`2026-10-${String(13 + n).padStart(2, "0")}T07:00:00Z`;

export function reading(f: Fixture, n: number) {
	fs.rmSync(path.join(f.common, STAMP), { force: true });
	const r = run(f, { env: { WFC_NOW: day(n) } });
	expect(r.status).toBe(0);
	return r;
}
export const readWrites = (f: Fixture) =>
	f
		.ghCalls()
		.filter((c) => /^issue (create|edit|close)/.test(c))
		.concat(f.issueBody.calls());
