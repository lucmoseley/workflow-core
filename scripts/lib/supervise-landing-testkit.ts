import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, vi } from "vitest";
import { readCurrentBootId, readProcStartOf } from "./arbiter-proc.js";
import { installGhStubServer } from "./gh-stub.ts";
import { defineTemplate } from "./git-fixture.ts";
import {
	hasEveryLanderExited,
	landerPidIn,
	OWN_CORE,
	seedAdopterTree,
} from "./lander-testkit.ts";
import { runInProcess } from "./run-in-process.js";
import { waitUntil } from "./wait-for.ts";

const SUPERVISE = path.resolve(__dirname, "../supervise-landing.js");
export const MIN = 60 * 1000;

export let tmp: string;
export let work: string;
export let remote: string;
export let store: string;
export let runs: string;
let ghEnv: NodeJS.ProcessEnv;
let landers: number[];

export const git = (cwd: string, args: string[], env: NodeJS.ProcessEnv = {}) =>
	execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		env: { ...process.env, ...env },
	}).trim();

export const commit = (name: string, ago: number, ...branches: string[]) => {
	fs.writeFileSync(path.join(work, name), name);
	git(work, ["add", "-A"]);
	git(work, ["commit", "-qm", name], {
		GIT_COMMITTER_DATE: new Date(Date.now() - ago).toISOString(),
	});
	for (const b of branches) git(work, ["push", "-q", "origin", `HEAD:${b}`]);
	return git(work, ["rev-parse", "HEAD"]);
};

export const markers = () => path.join(work, ".claude", "tmp", "markers");

export const landedAgo = (ago: number) => {
	fs.mkdirSync(markers(), { recursive: true });
	fs.writeFileSync(
		path.join(markers(), ".queue-log.jsonl"),
		`${JSON.stringify({
			at: new Date(Date.now() - ago).toISOString(),
			event: "land",
			ref: "refs/heads/queue/earlier",
			sha: "c".repeat(40),
		})}\n`,
	);
};

export const beat = (extra: Record<string, unknown> = {}) => {
	fs.mkdirSync(markers(), { recursive: true });
	fs.writeFileSync(
		path.join(markers(), ".queue-lander-heartbeat.json"),
		JSON.stringify({
			pid: process.pid,
			procStart: readProcStartOf(process.pid),
			bootId: readCurrentBootId(),
			at: new Date().toISOString(),
			batch: null,
			...extra,
		}),
	);
};

export const supervise = (args: string[] = []) => {
	const r = runInProcess(SUPERVISE, args, {
		cwd: work,
		env: {
			...process.env,
			...ghEnv,
			WFC_MODULES: "",
			WFC_REFILL_DIR: tmp,
			WFC_UPTIME_S: "86400",
			CLAUDE_PROJECT_DIR: work,
			CLAUDE_CODE_SESSION_ID: "",
		},
	});
	const pid = landerPidIn(r.stdout);
	if (pid !== undefined) landers.push(pid);
	return r;
};

export const readIssues = () => JSON.parse(fs.readFileSync(store, "utf8"));

const STALL = "Landing queue stalled: main has not moved for 2 h";
export const stallTickets = () =>
	readIssues().filter((i: { title: string }) => i.title === STALL);

const template = defineTemplate((dir) => {
	const bare = path.join(dir, "remote.git");
	const clone = path.join(dir, "work");
	git(dir, ["init", "-q", "--bare", "-b", "main", bare]);
	git(dir, ["clone", "-q", bare, clone]);
	git(clone, ["config", "user.email", "t@t"]);
	git(clone, ["config", "user.name", "t"]);
	fs.mkdirSync(path.join(clone, ".claude"), { recursive: true });
	fs.writeFileSync(
		path.join(clone, ".claude", "workflow-core.json"),
		JSON.stringify({ tracker: "o/here" }),
	);
	seedAdopterTree(clone);
	git(clone, ["add", "-A"]);
});

const serveGh = installGhStubServer(`const fs = require("node:fs");
const path = require("node:path");
const a = argv;
const read = () => JSON.parse(fs.readFileSync(path.join(env.GH_STUB_DIR, "issues.json"), "utf8"));
const write = (all) => fs.writeFileSync(path.join(env.GH_STUB_DIR, "issues.json"), JSON.stringify(all));
const print = (o) => out(typeof o === "string" ? o : JSON.stringify(o));
const flag = (name) => a[a.indexOf(name) + 1];
const is = (...words) => words.every((w, i) => a[i] === w);
if (is("issue", "list")) {
	const state = flag("--state");
	print(read().filter((i) => state === "all" || i.state === state.toUpperCase()));
} else if (is("api") && a[1].endsWith("/labels")) {
	print([["urgent", "bug", "takes:implement", "kind:ticket", "origin:lander-script", "origin:ci-red"].map((name) => ({ name }))]);
} else if (is("issue", "create")) {
	const all = read();
	const number = 100 + all.length;
	const labels = a.flatMap((w, i) => (w === "--label" ? [{ name: a[i + 1] }] : []));
	all.push({ number, title: flag("--title"), state: "OPEN", labels, body: stdin });
	write(all);
	print("https://github.com/o/here/issues/" + number + "\\n");
} else if (is("issue", "view")) {
	const issue = read().find((i) => String(i.number) === a[2]);
	print(a.includes("--jq") ? issue.body : { body: issue.body });
} else if (is("issue", "edit")) {
	const all = read();
	const issue = all.find((i) => String(i.number) === a[2]);
	if (a.includes("--body-file")) issue.body = fs.readFileSync(path.resolve(cwd, flag("--body-file")), "utf8");
	a.forEach((w, i) => w === "--add-label" && issue.labels.push({ name: a[i + 1] }));
	write(all);
} else if (is("issue", "close")) {
	const all = read();
	const issue = all.find((i) => String(i.number) === a[2]);
	issue.state = "CLOSED";
	issue.closeComment = flag("--comment");
	write(all);
} else if (is("run", "list")) {
	print(fs.readFileSync(path.join(env.GH_STUB_DIR, "runs.json"), "utf8"));
} else print("[]");
`);

export const installLandingSandbox = () => {
	beforeEach(() => {
		tmp = fs.mkdtempSync(path.join(os.tmpdir(), "supervise-landing-"));
		template.instantiate(tmp);
		remote = path.join(tmp, "remote.git");
		work = path.join(tmp, "work");
		vi.stubEnv("WORKFLOW_CORE_DIR", OWN_CORE);
		store = path.join(tmp, "issues.json");
		fs.writeFileSync(store, "[]");
		runs = path.join(tmp, "runs.json");
		fs.writeFileSync(runs, "[]");
		ghEnv = serveGh(tmp).env;
		const level = path.join(tmp, "level-stub.js");
		fs.writeFileSync(level, "");
		vi.stubEnv("WFC_LEVEL_MAIN_SCRIPT", level);
		landers = [];
	});

	afterEach(async () => {
		await waitUntil(`landers ${landers} to exit`, () =>
			hasEveryLanderExited(landers, path.join(markers(), ".lander.pid")),
		);
		fs.rmSync(tmp, { recursive: true, force: true });
	});
};
