// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { buildStartedLine } from "./lib/lander-start.js";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.resolve(__dirname, "measure-landing-pool.js");
const S = 1000;
const NOW = Date.now();
const SINCE = NOW - 10 * 3600 * S;
const CARRIED = NOW - 5 * 3600 * S;
const iso = (t: number) => new Date(t).toISOString();

let home: string;
let core: string;
let measured: string;

const git = (cwd: string, args: string[], env: NodeJS.ProcessEnv = {}) =>
	execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		env: {
			...process.env,
			GIT_AUTHOR_NAME: "t",
			GIT_AUTHOR_EMAIL: "t@t",
			GIT_COMMITTER_NAME: "t",
			GIT_COMMITTER_EMAIL: "t@t",
			...env,
		},
	}).trim();

const write = (file: string, text: string) => {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, text);
};

const markers = (root: string) => path.join(root, ".claude", "tmp", "markers");

const checkout = (name: string) => {
	const root = path.join(home, name);
	fs.mkdirSync(root);
	git(root, ["init", "-q", "-b", "main"]);
	write(
		path.join(root, ".claude", "workflow-core.json"),
		JSON.stringify({ modules: [] }),
	);
	return root;
};

const settings = (ref: string) =>
	JSON.stringify({
		enabledPlugins: { "workflow-core@wfc": true },
		extraKnownMarketplaces: {
			wfc: { source: { source: "github", repo: "o/wfc", ref } },
		},
	});

const pin = (root: string, ref: string, at: number) => {
	write(path.join(root, ".claude", "settings.json"), settings(ref));
	git(root, ["add", ".claude/settings.json"]);
	const date = `${Math.floor(at / S)} +0000`;
	git(root, ["commit", "-q", "-m", `pin ${ref}`], {
		GIT_COMMITTER_DATE: date,
		GIT_AUTHOR_DATE: date,
	});
};

const release = (tag: string, source: string) => {
	const tree = git(core, ["mktree"], {});
	const commit = git(core, [
		"commit-tree",
		tree,
		"-m",
		`Release ${tag}\n\nrendered from ${source}`,
	]);
	git(core, ["tag", tag, commit]);
};

const green = (end: number, secs: number, sha: string) => [
	`${iso(end - secs * S)} test-sha ${sha}`,
	`${iso(end)} fast-forward-main ${sha}`,
];

const stays = (end: number, lengths: number[]) =>
	lengths
		.flatMap((secs, k) => {
			const ref = `refs/heads/queue/s${end}-${k}`;
			const sha = String(k).padStart(40, "0");
			const at = end - k * 60 * S;
			return [
				{ at: iso(at - secs * S), event: "take", ref, sha },
				{ at: iso(at), event: "land", ref, sha },
			];
		})
		.sort((a, b) => a.at.localeCompare(b.at))
		.map((r) => JSON.stringify(r))
		.join("\n");

beforeAll(() => {
	home = fs.mkdtempSync(path.join(os.tmpdir(), "landing-pool-"));
	core = checkout("workflow-core");
	write(
		path.join(core, ".claude-plugin", "plugin.json"),
		JSON.stringify({ name: "workflow-core" }),
	);
	git(core, ["add", "."]);
	git(core, ["commit", "-q", "-m", "before"]);
	const before = git(core, ["rev-parse", "HEAD"]);
	git(core, ["commit", "-q", "--allow-empty", "-m", "measured"]);
	measured = git(core, ["rev-parse", "HEAD"]);
	git(core, ["update-ref", "refs/remotes/origin/main", measured]);
	release("v2.2.0", before);
	release("v2.3.0", measured);

	write(
		path.join(markers(core), ".lander.log"),
		`${green(NOW - 2 * 3600 * S, 100, "c1").join("\n")}\n`,
	);
	write(
		path.join(markers(core), ".queue-log.jsonl"),
		`${stays(NOW - 600 * S, [400, 200, 200, 200, 200, 200, 200, 200, 200, 200])}\n`,
	);

	const lodge = checkout("lodge");
	pin(lodge, "v2.2.0", SINCE - 3600 * S);
	pin(lodge, "v2.3.0", CARRIED);
	write(
		path.join(markers(lodge), ".lander.log"),
		`${green(NOW - 2 * 3600 * S, 10, "l1").join("\n")}\n`,
	);
	write(
		path.join(markers(lodge), ".queue-log.jsonl"),
		`${stays(CARRIED - 600 * S, [900])}\n${stays(NOW - 300 * S, [40, 40, 5, 5, 5])}\n`,
	);

	pin(checkout("behind"), "v2.2.0", SINCE - 3600 * S);

	const started = (t: number, code: string) =>
		buildStartedLine(
			{ started: 1, waiting: ["queue/x"], owed: [] },
			{ at: iso(t), by: "x", log: "x", code },
		);
	const served = checkout("served");
	pin(served, "v2.2.0", SINCE - 3600 * S);
	write(
		path.join(markers(served), ".lander.log"),
		`${[
			started(NOW - 4 * 3600 * S, measured),
			...green(NOW - 3.5 * 3600 * S, 10, "v1"),
			started(NOW - 3600 * S, "v2.2.0"),
			started(NOW - 1200 * S, "v2.3.0"),
		].join("\n")}\n`,
	);
	write(
		path.join(markers(served), ".queue-log.jsonl"),
		`${[
			stays(NOW - 3 * 3600 * S, [40, 5]),
			stays(NOW - 3600 * S + 60 * S, [300]),
			stays(NOW - 1800 * S, [900]),
			stays(NOW - 300 * S, [20]),
		].join("\n")}\n`,
	);

	const early = checkout("early");
	pin(early, "v2.2.0", SINCE - 3600 * S);
	const noise = `${iso(SINCE - 3600 * S)} noise ${"x".repeat(70)}\n`;
	write(
		path.join(markers(early), ".lander.log"),
		`${started(SINCE - 2 * 3600 * S, measured)}\n${noise.repeat(50_000)}${green(NOW - 3 * 3600 * S, 10, "e1").join("\n")}\n`,
	);
	write(
		path.join(markers(early), ".queue-log.jsonl"),
		`${stays(NOW - 2 * 3600 * S, [20, 5])}\n`,
	);

	const reap = (t: number) => JSON.stringify({ at: iso(t), path: "x" });
	write(
		path.join(core, ".git", "wfc-reaped-worktrees.jsonl"),
		`${[reap(SINCE - 60 * S), reap(NOW - 3600 * S), reap(NOW - 60 * S)].join("\n")}\n`,
	);
	write(
		path.join(lodge, ".git", "wfc-reaped-worktrees.jsonl"),
		`${reap(NOW - 60 * S)}\n`,
	);
});

afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

const run = (args: string[], cwd = core) => {
	const env: NodeJS.ProcessEnv = { ...process.env, HOME: home };
	delete env.CLAUDE_PROJECT_DIR;
	delete env.WFC_REPO_ROOT;
	delete env.WFC_MODULES;
	return runInProcess(SCRIPT, args, { cwd, env });
};

const json = (args: string[]) => {
	const r = run([...args, "--json"]);
	expect(r.stderr).toBe("");
	expect(r.status).toBe(0);
	return JSON.parse(r.stdout);
};

it("pools every checkout running the sha, an adopter only from when its pin carried it", () => {
	const d = json(["stays", "--since", iso(SINCE), "--carrying", measured]);
	expect(d.repos.map((r: { name: string }) => r.name)).toEqual([
		"early",
		"lodge",
		"served",
		"workflow-core",
	]);
	expect(
		d.repos.find((r: { name: string }) => r.name === "lodge").unnamedFrom,
	).toBe(iso(Math.floor(CARRIED / S) * S));
	expect(d.left).toEqual([
		{
			name: "behind",
			why: "its pin v2.2.0 does not carry the sha, and no lander run names code carrying it",
		},
	]);
});

it("judges each checkout's stays against its own target and pools the counts", () => {
	const d = json(["stays", "--since", iso(SINCE), "--carrying", measured]);
	const byName = Object.fromEntries(
		d.repos.map((r: { name: string }) => [r.name, r]),
	);
	expect(byName["workflow-core"]).toMatchObject({
		stays: 10,
		overTarget: 1,
		targetMs: 300 * S,
	});
	expect(byName.lodge).toMatchObject({
		stays: 5,
		overTarget: 2,
		targetMs: 30 * S,
	});
	expect(byName.served).toMatchObject({
		stays: 3,
		overTarget: 1,
		targetMs: 30 * S,
	});
	expect(byName.early).toMatchObject({
		stays: 2,
		overTarget: 0,
		targetMs: 30 * S,
	});
	expect(d).toMatchObject({ stays: 20, overTarget: 4, over: false });
});

it("prints each checkout's count and the left-out ones in its text reading", () => {
	const r = run(["stays", "--since", iso(SINCE), "--carrying", measured]);
	expect(r.stdout).toMatch(
		new RegExp(
			`^queue stays taken and landed or dropped from ${iso(SINCE).replace(/\./g, "\\.")} to \\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z, half-open, every checkout`,
		),
	);
	expect(r.stdout).toContain("  lodge: 5 stay(s), 2 over its target of 30 s");
	expect(r.stdout).toContain("when its pin v2.3.0 first carried it");
	expect(r.stdout).toContain("behind (its pin v2.2.0 does not carry the sha");
	expect(r.stdout).toContain(
		"only under lander runs whose code carries it, as its pin v2.2.0 does not carry the sha",
	);
	expect(r.stdout).toContain(
		"pooled: 4 of 20 stay(s) over their checkout's target",
	);
});

it("counts reaps in every checkout's record, naming one with none", () => {
	const d = json(["reaps", "--since", iso(SINCE)]);
	expect(d.total).toBe(3);
	expect(d.since).toBe(iso(SINCE));
	expect(Date.parse(d.until)).toBeGreaterThan(SINCE);
	const r = run(["reaps", "--since", iso(SINCE)]);
	expect(r.stdout).toContain(
		`worktree reaps logged from ${iso(SINCE)} to ${d.until.slice(0, 11)}`,
	);
	expect(r.stdout).toContain("  behind: 0 (no wfc-reaped-worktrees.jsonl)");
	expect(r.stdout).toContain("  workflow-core: 2");
});

it("accepts a bare date and <N>d for --since", () => {
	expect(json(["reaps", "--since", "2d"]).total).toBe(4);
	expect(
		json(["reaps", "--since", iso(NOW - 2 * 86_400_000).slice(0, 10)]).total,
	).toBe(4);
});

it("fails a pooled reading outside workflow-core, or of a sha naming no commit, with exit 1", () => {
	const outside = run(
		["stays", "--since", iso(SINCE), "--carrying", measured],
		path.join(home, "lodge"),
	);
	expect(outside.status).toBe(1);
	expect(outside.stderr).toContain("runs in workflow-core");
	const unknown = run([
		"stays",
		"--since",
		iso(SINCE),
		"--carrying",
		"0".repeat(40),
	]);
	expect(unknown.status).toBe(1);
	expect(unknown.stderr).toContain("names no commit");
});

it.each([
	[["stays", "--since", iso(SINCE)], "stays needs --carrying <sha>"],
	[["reaps"], "--since is required"],
	[["reaps", "--since", "yesterday"], "--since takes an RFC 3339 time"],
	[
		["reaps", "--since", iso(SINCE).slice(0, 19)],
		"--since takes an RFC 3339 time",
	],
	[
		["stays", "--since", "yesterday", "--carrying", "HEAD"],
		"--since takes an RFC 3339 time",
	],
	[["reaps", "--since", iso(NOW + 3600 * S)], "--since must fall before"],
	[
		["stays", "--since", iso(NOW + 3600 * S), "--carrying", "HEAD"],
		"--since must fall before",
	],
])("refuses the command line %j with exit 2 and the usage", (args, why) => {
	const r = run(args);
	expect(r.status).toBe(2);
	expect(r.stderr).toContain(why);
	expect(r.stderr).toContain(
		"\n\nusage: node scripts/measure-landing-pool.js stays",
	);
});
