import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { RECORDED_SHAPES } from "./gh-fake.ts";
import { installGhStubServer } from "./gh-stub.ts";
import {
	copyTemplate,
	initGitRepo,
	mkScratchDir,
	setCutOver,
} from "./git-fixture.ts";
import { keptSpawn } from "./kept-spawn.js";
import { projectSlug } from "./project-slug.js";
import { addDebt, roundDebt } from "./rulings-owed.mts";
import { buildEntry, type Row, writeRegister } from "./rulings-testkit.ts";

const SCRIPT = path.resolve(__dirname, "..", "record-ruling.mts");

const HANDLER = `${RECORDED_SHAPES}
const fs = require("node:fs");
const path = require("node:path");
const f = (n) => path.join(env.STUB_DIR, n);
const a = argv;
const say = (o) => { out(typeof o === "string" ? o : JSON.stringify(o)); exit(0); };
const log = (o) => fs.appendFileSync(f("calls.jsonl"), JSON.stringify(o) + "\\n");
const logged = () => (fs.existsSync(f("calls.jsonl")) ? fs.readFileSync(f("calls.jsonl"), "utf8").split("\\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const refused = () => fs.existsSync(f("refuses.txt")) && a.join(" ").startsWith(fs.readFileSync(f("refuses.txt"), "utf8"));
if (refused()) { err("HTTP 502: Bad Gateway\\n"); exit(1); }
const citer = /^repos\\/acme\\/widgets\\/issues\\/(\\d+)\\/comments/.exec(a[1] ?? "")?.[1];
if (a[0] === "api" && JSON.parse(fs.readFileSync(f("citers.json"), "utf8")).some((c) => String(c.number) === citer))
	say(asRecorded("commentsPage", [logged().filter((c) => c.comment === citer).map((c, i) => ({ id: i, body: c.body, html_url: "https://github.com/acme/widgets/issues/" + citer + "#issuecomment-" + i, created_at: "2026-12-13T10:00:00Z", user: { login: "me" } }))]));
if (a[0] === "issue" && a[1] === "list" && (a[a.indexOf("--search") + 1] ?? "").includes(" in:body")) say(JSON.parse(fs.readFileSync(f("citers.json"), "utf8")));
if (a[0] === "issue" && a[1] === "comment") { log({ comment: a[2], body: stdin }); say("https://github.com/acme/widgets/issues/" + a[2] + "#issuecomment-1\\n"); }
if (a[0] === "api" && a[1] === "repos/acme/widgets/labels") say([[{ name: "takes:implement" }, { name: "origin:founder" }]]);
if (a[0] === "api" && a[1] === "user") say({ login: "me" });
if (a[0] === "api" && a[1] === "repos/acme/widgets/issues/12/comments") say([fs.existsSync(f("posted.json")) ? JSON.parse(fs.readFileSync(f("posted.json"), "utf8")) : []]);
if (a[0] === "api" && a[1].startsWith("repos/") && a[1].endsWith("/comments")) {
	log({ read: a[1] });
	if (fs.existsSync(f("comments.json"))) say([JSON.parse(fs.readFileSync(f("comments.json"), "utf8"))]);
	err("HTTP 404: Not Found\\n");
	exit(1);
}
if (a[0] === "issue" && a[1] === "list") say([]);
if (a[0] === "api" && a[1] === "graphql") say({ data: { search: { nodes: [], pageInfo: { hasNextPage: false } } } });
if (a[0] === "api" && a[1].startsWith("repos/acme/widgets/issues") && a.some((x) => String(x).startsWith("since=")))
	say(asRecorded("issuesPage", [logged().filter((c) => c.create).map((c) => ({ number: 901, title: c.create }))]));
if (a[0] === "issue" && a[1] === "create") {
	const title = a[a.indexOf("--title") + 1];
	const labels = a.flatMap((x, i) => (a[i - 1] === "--label" ? [x] : []));
	log({ create: title, labels, body: stdin });
	say("https://github.com/acme/widgets/issues/901\\n");
}
err("gh stub: unsupported: " + a.join(" ") + "\\n");
exit(1);
`;
const serveGh = installGhStubServer(HANDLER);

export let dir: string;
export let hooks: string;
export let stubs: string;

beforeEach(() => {
	dir = mkScratchDir("record-ruling-");
	hooks = mkScratchDir("record-ruling-hooks-");
	stubs = mkScratchDir("record-ruling-gh-");
	initGitRepo(dir, hooks);
	fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
	fs.writeFileSync(
		path.join(dir, ".claude", "workflow-core.json"),
		JSON.stringify({ contract: 1, founder: "T", tracker: "acme/widgets" }),
	);
	fs.writeFileSync(path.join(stubs, "citers.json"), "[]");
	execFileSync("git", ["add", "."], { cwd: dir });
	execFileSync("git", ["commit", "-qm", "init"], { cwd: dir });
	setCutOver(dir, false);
});
afterEach(() => {
	for (const d of [dir, hooks, stubs])
		fs.rmSync(d, { recursive: true, force: true });
});

const buildSpawnOptions = (sid: string, cwd: string, env: object = {}) => ({
	cwd,
	encoding: "utf8" as const,
	env: {
		...process.env,
		...serveGh(stubs).env,
		STUB_DIR: stubs,
		CLAUDE_CONFIG_DIR: path.join(stubs, "config"),
		CLAUDE_PROJECT_DIR: cwd,
		WFC_REPO_ROOT: cwd,
		CLAUDE_CODE_SESSION_ID: sid,
		WFC_PLUGIN_ROOT: path.join(__dirname, "..", ".."),
		...env,
	},
});

export const run = (args: string[], sid = "s1", cwd = dir, issue = 12) =>
	keptSpawn("boundary").spawnSync(
		process.execPath,
		[SCRIPT, String(issue), ...args],
		buildSpawnOptions(sid, cwd),
	);

const buildPreloaded = (preload: string, args: string[]) => [
	"--require",
	path.join(__dirname, "fixtures", preload),
	SCRIPT,
	"12",
	...args,
];

export const runKilledAfter = (call: string, args: string[]) =>
	keptSpawn("signal").spawnSync(
		process.execPath,
		buildPreloaded("kill-after.js", args),
		buildSpawnOptions("s1", dir, {
			KILL_SCRIPT: path.basename(SCRIPT),
			KILL_AFTER: call,
		}),
	);

const buildStateDirs = () => ({ repo: dir, stubs });

export const runCopiedAfter = (
	steps: Record<string, string>,
	to: string,
	args: string[],
) =>
	keptSpawn("boundary").spawnSync(
		process.execPath,
		buildPreloaded("copy-after.js", args),
		buildSpawnOptions("s1", dir, {
			COPY_SCRIPT: path.basename(SCRIPT),
			COPY_PLAN: JSON.stringify({ steps, from: buildStateDirs(), to }),
		}),
	);

export const copyState = (to: string) => {
	for (const [name, at] of Object.entries(buildStateDirs()))
		fs.cpSync(at, path.join(to, name), { recursive: true });
};

export const restoreState = (from: string) => {
	for (const [name, at] of Object.entries(buildStateDirs())) {
		fs.rmSync(at, { recursive: true, force: true });
		copyTemplate(path.join(from, name), at, fs.cpSync);
	}
	execFileSync("git", ["config", "core.hooksPath", hooks], { cwd: dir });
};

export const refuseGh = (call: string) => {
	const file = path.join(stubs, "refuses.txt");
	fs.writeFileSync(file, call);
	return () => fs.rmSync(file);
};

export const refuseCommits = () => {
	const hook = path.join(hooks, "pre-commit");
	fs.writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
	return () => fs.rmSync(hook);
};

export const seedCiters = (id: string, ...numbers: number[]) =>
	fs.writeFileSync(
		path.join(stubs, "citers.json"),
		JSON.stringify(
			numbers.map((number) => ({ number, body: `Rulings: ${id}` })),
		),
	);

export const readEntries = (root = dir): Row[] =>
	fs
		.readFileSync(path.join(root, ".claude/rulings/register.jsonl"), "utf8")
		.split("\n")
		.filter(Boolean)
		.map((l) => JSON.parse(l));
export const readKeys = () =>
	JSON.parse(
		fs.readFileSync(path.join(dir, ".claude/rulings/keys.json"), "utf8"),
	);
export const readLastCommit = () =>
	execFileSync("git", ["log", "-1", "--format=%s", "--name-only"], {
		cwd: dir,
		encoding: "utf8",
	});
export const readCalls = (): Record<string, unknown>[] => {
	const file = path.join(stubs, "calls.jsonl");
	return fs.existsSync(file)
		? fs
				.readFileSync(file, "utf8")
				.split("\n")
				.filter(Boolean)
				.map((l) => JSON.parse(l))
		: [];
};
export const writeFile = (rel: string, text = "") => {
	fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
	fs.writeFileSync(path.join(dir, rel), text);
};

export const writeTranscript = (rows: object[]) => {
	const file = path.join(
		stubs,
		"config/projects",
		projectSlug(dir),
		"s1.jsonl",
	);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n"));
};

export const ROUND_LINK =
	"https://github.com/acme/gadgets/issues/7#issuecomment-55";
export const ROUND =
	"❓ **Q3** Keep asking?\n(A) Yes\nConfidence: 50% (40% - 60%). x";
export const writeThread = (...bodies: string[]) =>
	fs.writeFileSync(
		path.join(stubs, "comments.json"),
		JSON.stringify(
			bodies.map((body, i) => ({
				body,
				html_url: `https://github.com/acme/gadgets/issues/7#issuecomment-${54 + i}`,
				created_at: "2026-12-13T10:00:00Z",
			})),
		),
	);

const governedFiles = (rows: Row[]) =>
	rows.flatMap((r) =>
		Array.isArray(r.governs)
			? r.governs.map((g) => String(g).split("#")[0] ?? "")
			: [],
	);

export const seed = (rows: Row[], k: object = {}) => {
	writeRegister(dir, rows, k);
	for (const f of governedFiles(rows))
		if (!fs.existsSync(path.join(dir, f))) writeFile(f);
	execFileSync("git", ["add", "."], { cwd: dir });
	execFileSync("git", ["commit", "-qm", "seed"], { cwd: dir });
};

export const KEYED = ["--keys", "form", "--new-key", "form=clip"];

export const buildRuling = (statement: string) => [
	"--statement",
	statement,
	...KEYED,
	"--words",
	"accepted-option",
	"--pick",
	"recommended",
	"--source",
	"acme/widgets#12 Q1 (A)",
];
export const RULING = buildRuling("Every move's video explains form aloud.");

export const askedRound = () => {
	const debt = roundDebt("❓ **Q1** — Clip?\n\n❓ **Q2** — Voice?");
	if (!debt) throw new Error("no round");
	addDebt("s1", debt, dir);
	return debt.asks ?? {};
};

export const buildOld = (over: Row = {}) =>
	buildEntry("R1", { governs: ["guides/move.html"], ...over });
export const answered = () => {
	addDebt("s1", { cause: "round", source: "r", questions: ["1"] }, dir);
	return [...RULING, "--question", "1"];
};
