// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readCurrentBootId, readProcStartOf } from "./lib/arbiter-proc.js";
import { coreFile } from "./lib/core-path-testkit.ts";
import { deadPid } from "./lib/dead-pid-testkit.ts";
import { defineTemplate } from "./lib/git-fixture.ts";
import { runInProcess } from "./lib/run-in-process.js";

const CHECK = path.resolve(__dirname, "check-landing-stall.js");
const MIN = 60 * 1000;

let tmp: string;
let work: string;
let uptimeS: string;

const git = (cwd: string, args: string[], env: NodeJS.ProcessEnv = {}) =>
	execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		env: { ...process.env, ...env },
	}).trim();

const commit = (name: string, ago: number) => {
	fs.writeFileSync(path.join(work, name), name);
	git(work, ["add", "-A"]);
	git(work, ["commit", "-qm", name], {
		GIT_COMMITTER_DATE: new Date(Date.now() - ago).toISOString(),
	});
};

const queueRef = (name: string, ago: number) => {
	commit(name, ago);
	git(work, ["push", "-q", "origin", `HEAD:refs/heads/queue/${name}`]);
	git(work, ["reset", "-q", "--hard", "origin/main"]);
};

const markers = () => path.join(work, ".claude", "tmp", "markers");

const writeMarker = (name: string, body: object) => {
	fs.mkdirSync(markers(), { recursive: true });
	fs.writeFileSync(path.join(markers(), name), JSON.stringify(body));
};

const beat = (ago: number) =>
	writeMarker(".queue-lander-heartbeat.json", {
		pid: deadPid(),
		at: new Date(Date.now() - ago).toISOString(),
		batch: null,
	});

const check = () => {
	const env: NodeJS.ProcessEnv = {
		...process.env,
		WFC_MODULES: "",
		CLAUDE_PROJECT_DIR: work,
		WFC_LANDER_START_GRACE_MS: "0",
		WFC_UPTIME_S: uptimeS,
	};
	delete env.WFC_NOTIFY_PERSIST;
	return runInProcess(CHECK, ["--notify"], { cwd: work, env });
};

const remoteAndClone = defineTemplate((at) => {
	const remote = path.join(at, "remote.git");
	const clone = path.join(at, "work");
	git(at, ["init", "-q", "--bare", "-b", "main", remote]);
	git(at, ["clone", "-q", remote, clone]);
	git(clone, ["config", "user.email", "t@t"]);
	git(clone, ["config", "user.name", "t"]);
	fs.writeFileSync(path.join(clone, "seed"), "seed");
	git(clone, ["add", "-A"]);
	git(clone, ["commit", "-qm", "seed"], {
		GIT_COMMITTER_DATE: new Date().toISOString(),
	});
	git(clone, ["push", "-q", "origin", "HEAD:main"]);
});

beforeEach(() => {
	uptimeS = "86400";
	tmp = remoteAndClone.instantiate(
		fs.mkdtempSync(path.join(os.tmpdir(), "landing-stall-")),
	);
	work = path.join(tmp, "work");
});

afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const mainAt = (ago: number) => {
	commit("main", ago);
	git(work, ["push", "-q", "origin", "HEAD:main"]);
};

const HINT = `Run the queue lander by hand to see where it stops: node ${coreFile("scripts/queue-lander.js")} run`;

it("warns of a stall where a queue ref has waited and main has stood over 2 h, naming both", () => {
	mainAt(8 * 60 * MIN);
	queueRef("old", 121 * MIN);
	beat(0);

	const r = check();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).toContain("LANDING-STALLED");
	expect(r.stdout).toContain(
		`with queue/old ${git(work, ["rev-parse", "--short=9", "origin/queue/old"])} waiting since`,
	);
	expect(r.stdout).toContain(HINT);
	expect(r.stdout).not.toContain("LANDER-DEAD");
});

it("warns of no stall where the machine booted within 2 h, though the queue ref has waited longer (#4055)", () => {
	mainAt(8 * 60 * MIN);
	queueRef("old", 8 * 60 * MIN);
	beat(0);
	uptimeS = "37";

	const r = check();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).not.toContain("LANDING-STALLED");
});

it("dates the boot from the machine's own uptime under a garbled WFC_UPTIME_S (#7386)", () => {
	mainAt(8 * 60 * MIN);
	beat(0);
	uptimeS = "soon";

	const r = check();

	expect(r.status, r.stderr).toBe(0);
	const rec = JSON.parse(
		fs.readFileSync(path.join(markers(), ".machine-wake.json"), "utf8"),
	);
	expect(Number.isFinite(rec.startedAt)).toBe(true);
	expect(rec.startedAt).toBeLessThanOrEqual(Date.now());
});

const HOUR_S = 3600;
const startedAgo = () => Date.now() - Number(uptimeS) * 1000;

it("warns of no stall on the reading that finds the machine has slept since the last, then dates the wake from it (#4055)", () => {
	mainAt(8 * 60 * MIN);
	queueRef("old", 8 * 60 * MIN);
	beat(0);
	uptimeS = String(30 * HOUR_S);
	writeMarker(".machine-wake.json", {
		startedAt: startedAgo() - 8 * HOUR_S * 1000,
		wokeAt: startedAgo() - 8 * HOUR_S * 1000,
	});
	const before = Date.now();

	const r = check();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).not.toContain("LANDING-STALLED");
	const rec = JSON.parse(
		fs.readFileSync(path.join(markers(), ".machine-wake.json"), "utf8"),
	);
	expect(rec.floor).toBeGreaterThanOrEqual(before);
});

it("warns of a stall where the machine woke over 2 h ago and has not slept since (#4055)", () => {
	mainAt(8 * 60 * MIN);
	queueRef("old", 8 * 60 * MIN);
	beat(0);
	uptimeS = String(30 * HOUR_S);
	writeMarker(".machine-wake.json", {
		startedAt: startedAgo(),
		wokeAt: Date.now() - 121 * MIN,
	});

	expect(check().stdout).toContain("LANDING-STALLED");
});

it("warns of no stall where the oldest queue ref was pushed within 2 h, though main has stood longer (#3303)", () => {
	mainAt(8 * 60 * MIN);
	queueRef("new", 10 * MIN);
	beat(0);

	const r = check();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).toBe("");
});

const logRows = (...rows: ["land" | "enqueue", number][]) => {
	fs.mkdirSync(markers(), { recursive: true });
	fs.writeFileSync(
		path.join(markers(), ".queue-log.jsonl"),
		rows
			.map(([event, ago]) =>
				JSON.stringify({
					at: new Date(Date.now() - ago).toISOString(),
					event,
					ref: "refs/heads/queue/earlier",
					sha: "c".repeat(40),
				}),
			)
			.join("\n")
			.concat("\n"),
	);
};

it("warns of no stall where the queue log's newest land row is within 2 h, though main's tip and an older row are not", () => {
	mainAt(5 * 60 * MIN);
	queueRef("old", 5 * 60 * MIN);
	beat(0);
	logRows(["land", 30 * MIN], ["land", 4 * 60 * MIN]);

	const r = check();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).not.toContain("LANDING-STALLED");
});

it("warns of no stall where main's tip is within 2 h, though every land row is older, as a push by hand leaves it", () => {
	mainAt(30 * MIN);
	queueRef("old", 5 * 60 * MIN);
	beat(0);
	logRows(["land", 5 * 60 * MIN]);

	const r = check();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).not.toContain("LANDING-STALLED");
});

it("warns of a stall where only an enqueue row is within 2 h, which never moves main", () => {
	mainAt(5 * 60 * MIN);
	queueRef("old", 5 * 60 * MIN);
	beat(0);
	logRows(["land", 5 * 60 * MIN], ["enqueue", MIN]);

	expect(check().stdout).toContain("LANDING-STALLED");
});

it("names a dead lander where a queue ref waits and no markers directory exists yet", () => {
	queueRef("new", MIN);

	const r = check();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).toContain("LANDER-DEAD");
});

it("warns of nothing where main moved recently and the lander beats", () => {
	queueRef("new", MIN);
	beat(0);

	const r = check();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).toBe("");
});

it("warns of a dead lander where its heartbeat is stale while a queue ref waits", () => {
	queueRef("new", MIN);
	beat(30 * MIN);

	const r = check();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).toContain("LANDER-DEAD");
	expect(r.stdout).toContain(HINT);
	expect(r.stdout).not.toContain("LANDING-STALLED");
});

it("names a hung lander by its pid and points at its process, not a run by hand, which its lock would turn away (#5606)", () => {
	queueRef("new", MIN);
	writeMarker(".queue-lander-heartbeat.json", {
		pid: process.pid,
		procStart: readProcStartOf(process.pid),
		bootId: readCurrentBootId(),
		at: new Date(Date.now() - 41 * MIN).toISOString(),
		batch: null,
	});

	const r = check();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).toContain("LANDER-HUNG — queue/new ");
	expect(r.stdout).toContain(`pid ${process.pid}, still runs`);
	expect(r.stdout).toContain(
		`ps -o pid,etime,args -p ${process.pid} --ppid ${process.pid}`,
	);
	expect(r.stdout).not.toContain(HINT);
	expect(r.stdout).not.toContain("LANDER-DEAD");
});

it("warns of nothing on a stale heartbeat and an old main where no queue ref waits", () => {
	mainAt(8 * 60 * MIN);
	beat(30 * MIN);

	const r = check();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).toBe("");
});

it("warns of the oldest queue ref waiting past the 60 min floor, timed from its tip with no log row", () => {
	beat(0);
	queueRef("fresh", 5 * MIN);
	queueRef("old", 61 * MIN);

	const r = check();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).toContain("QUEUE-STALLED — queue/old has waited 1 h 1 min");
	expect(r.stdout).toContain(HINT);
	expect(r.stdout).not.toContain("QUEUE-DEEP");
	expect(r.stdout).not.toContain("LANDING-STALLED");
});

it("warns of no queue finding where every queue ref is within its limits", () => {
	beat(0);
	queueRef("fresh", 5 * MIN);

	const r = check();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).not.toContain("QUEUE-");
});

it("reports a queue log it cannot read as a broken check, never a quiet queue", () => {
	queueRef("new", MIN);
	beat(0);
	fs.mkdirSync(path.join(markers(), ".queue-log.jsonl"));

	const r = check();

	expect(r.stdout).not.toBe("");
	expect(r.stdout).toMatch(/EISDIR/);
});
