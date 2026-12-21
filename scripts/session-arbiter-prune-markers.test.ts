// @vitest-environment node
// #7725

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
	buildArbiterCli,
	freshSandbox,
	gitRepo,
	live,
	registerSession,
	store,
} from "./lib/arbiter-testkit.ts";
import { recordsDir } from "./lib/hook-record.js";
import { markersDir } from "./lib/marker-root.js";
import { buildRepoReaders } from "./lib/session-arbiter-testkit.ts";
import { writeSystemdRun } from "./lib/systemd-run-fake.ts";
import { waitUntil } from "./lib/wait-for.ts";

const sb = freshSandbox();
const { cli, readListing: out, inRepo } = buildArbiterCli(sb);

const { readRefs } = buildRepoReaders(sb);

describe("prune-markers — what the sweep itself does, run inline", () => {
	const prefixes = [
		".concision-base-",
		".concision-nagged-",
		".concision-pass-",
		".codereview-nagged-",
		".codereview-pass-",
		".priced-options-nagged-",
		".round-check-nagged-",
		".selection-sum-nagged-",
	];
	const hour = 60 * 60 * 1000;
	const crumbPrefixes = [
		".hook-ran-guard-priced-options-",
		".hook-ran-guard-selection-sum-",
	];
	const aged = (full: string, ms: number) => {
		const when = new Date(Date.now() - ms);
		fs.writeFileSync(full, "");
		fs.utimesSync(full, when, when);
	};
	const markers = (sessionId: string) => {
		fs.mkdirSync(markersDir(sb.repo), { recursive: true });
		for (const p of prefixes)
			aged(path.join(markersDir(sb.repo), p + sessionId), 25 * hour);
	};
	const surviving = (sessionId: string) =>
		prefixes.filter((p) =>
			fs.existsSync(path.join(markersDir(sb.repo), p + sessionId)),
		);
	const crumbs = (sessionId: string, ms: number) => {
		fs.mkdirSync(recordsDir(sb.repo), { recursive: true });
		for (const p of crumbPrefixes)
			aged(path.join(recordsDir(sb.repo), p + sessionId), ms);
	};
	const crumbsLeft = (sessionId: string) =>
		crumbPrefixes.filter((p) =>
			fs.existsSync(path.join(recordsDir(sb.repo), p + sessionId)),
		);
	const latch = (id: string, agent: string, sessionId: string, ms: number) => {
		fs.mkdirSync(markersDir(sb.repo), { recursive: true });
		const full = path.join(
			markersDir(sb.repo),
			`.rule-injected-${id}-${agent}-${sessionId}`,
		);
		aged(full, ms);
		return full;
	};

	it("sweeps a finished session's markers and spares a live one's", () => {
		markers("ghost");
		markers("alice");
		live(sb, "alice");

		expect(cli(["prune-markers"]).status).toBe(0);

		expect(surviving("ghost")).toEqual([]);
		expect(surviving("alice")).toEqual(prefixes);
	});

	it("sweeps the Stop guards' block counters, mantahostels#1278's two and mantahostels#1308's third", () => {
		markers("ghost");
		live(sb, "someone-else");

		expect(cli(["prune-markers"]).status).toBe(0);

		for (const p of [
			".priced-options-nagged-",
			".round-check-nagged-",
			".selection-sum-nagged-",
		])
			expect(fs.existsSync(path.join(sb.repo, `${p}ghost`))).toBe(false);
	});

	it("spares a dead session's breadcrumb past the marker age but under a week", () => {
		markers("ghost");
		crumbs("ghost", 25 * hour);
		live(sb, "someone-else");

		expect(cli(["prune-markers"]).status).toBe(0);

		expect(surviving("ghost")).toEqual([]);
		expect(crumbsLeft("ghost")).toEqual(crumbPrefixes);
	});

	it("sweeps a dead session's breadcrumb once it is over a week old", () => {
		crumbs("ghost", 8 * 24 * hour);
		live(sb, "someone-else");

		expect(cli(["prune-markers"]).status).toBe(0);

		expect(crumbsLeft("ghost")).toEqual([]);
	});

	it("spares a live session's breadcrumb however old, past the guard name's hyphens", () => {
		crumbs("alice", 30 * 24 * hour);
		live(sb, "alice");

		expect(cli(["prune-markers"]).status).toBe(0);

		expect(crumbsLeft("alice")).toEqual(crumbPrefixes);
	});

	it("does not spare a breadcrumb whose id is only a prefix of a live id", () => {
		crumbs("alic", 8 * 24 * hour);
		live(sb, "alice");

		expect(cli(["prune-markers"]).status).toBe(0);

		expect(crumbsLeft("alic")).toEqual([]);
	});

	it("does not spare a breadcrumb whose id merely ends with a live id", () => {
		crumbs("xalice", 8 * 24 * hour);
		live(sb, "alice");

		expect(cli(["prune-markers"]).status).toBe(0);

		expect(crumbsLeft("xalice")).toEqual([]);
	});

	it("sweeps a finished session's aged rule latch", () => {
		const f = latch("one", "main", "ghost", 25 * hour);
		live(sb, "someone-else");

		expect(cli(["prune-markers"]).status).toBe(0);

		expect(fs.existsSync(f)).toBe(false);
	});

	it("spares a live session's rule latch however old, past the agent segment", () => {
		const f = latch("one", "main", "alice", 30 * 24 * hour);
		live(sb, "alice");

		expect(cli(["prune-markers"]).status).toBe(0);

		expect(fs.existsSync(f)).toBe(true);
	});

	it("spares a subagent's rule latch under the live parent it is keyed to", () => {
		const f = latch("one", "aac7cb4a45383cc850", "alice", 30 * 24 * hour);
		live(sb, "alice");

		expect(cli(["prune-markers"]).status).toBe(0);

		expect(fs.existsSync(f)).toBe(true);
	});

	it("never touches a file outside the swept families, however old", () => {
		fs.mkdirSync(markersDir(sb.repo), { recursive: true });
		const bystanders = [
			path.join(sb.repo, "package.json"),
			path.join(sb.repo, ".gitignore"),
			path.join(markersDir(sb.repo), ".concision-baseline-keep"),
		];
		for (const b of bystanders) aged(b, 400 * 24 * hour);
		live(sb, "alice");

		expect(cli(["prune-markers"]).status).toBe(0);

		expect(bystanders.filter((b) => !fs.existsSync(b))).toEqual([]);
	});

	it("never touches a non-breadcrumb file in the breadcrumb directory, however old", () => {
		crumbs("ghost", 400 * 24 * hour);
		const strays = [
			"notes.txt",
			".hook-ranked-ghost",
			"x.hook-ran-guard-ghost",
		].map((f) => path.join(recordsDir(sb.repo), f));
		for (const s of strays) aged(s, 400 * 24 * hour);
		live(sb, "alice");

		expect(cli(["prune-markers"]).status).toBe(0);

		expect(strays.filter((s) => !fs.existsSync(s))).toEqual([]);
		expect(crumbsLeft("ghost")).toEqual([]);
	});

	it("sweeps no family when the sessions registry cannot be read", () => {
		markers("ghost");
		crumbs("ghost", 8 * 24 * hour);
		const stuckLatch = latch("one", "main", "ghost", 25 * hour);
		const sessions = path.join(sb.home, "sessions");
		fs.rmSync(sessions, { recursive: true, force: true });
		fs.writeFileSync(sessions, "");

		expect(cli(["prune-markers"]).status).toBe(0);

		expect(surviving("ghost")).toEqual(prefixes);
		expect(crumbsLeft("ghost")).toEqual(crumbPrefixes);
		expect(fs.existsSync(stuckLatch)).toBe(true);
		expect(fs.readFileSync(store.errorLog(), "utf8")).toContain("pruneMarkers");
	});
});

describe("prune-markers --detach, the SessionStart form", () => {
	const docMap = "docs/doc-map.md";

	beforeEach(() => {
		gitRepo(sb);
		registerSession(sb, "alice", process.pid);
	});

	const aliceWrites = (rel: string, text: string) => {
		out(["check", inRepo(rel), "alice"]);
		fs.writeFileSync(inRepo(rel), text);
		out(["record", inRepo(rel), "alice"]);
	};

	it("exits 0 and says nothing, so a session start is never blocked", () => {
		const r = cli(["prune-markers", "--detach"]);
		expect(r.status).toBe(0);
		expect(`${r.stdout}${r.stderr}`).toBe("");
	});

	it("still sweeps, in the child it launched", async () => {
		aliceWrites(docMap, "alice's\n");
		expect(readRefs()).toHaveLength(1);
		fs.rmSync(store.paths.locksDir(), { recursive: true, force: true });

		expect(cli(["prune-markers", "--detach"]).status).toBe(0);

		await waitUntil("the detached sweep to clear the refs", () =>
			expect(readRefs()).toEqual([]),
		);
	}, 30_000);

	it("launches its sweep outside the session's scope, as no session, owned by the starter, capped", async () => {
		const fake = writeSystemdRun(fs.mkdtempSync(path.join(sb.dir, "sdr-")));
		const r = cli(["prune-markers", "--detach"], {
			WFC_SYSTEMD_RUN: fake.bin,
			CLAUDE_CODE_SESSION_ID: "starter",
			CLAUDE_JOB_DIR: "/the/job",
		});
		expect(r.status).toBe(0);
		await waitUntil("one systemd-run call", () =>
			expect(fake.calls()).toHaveLength(1),
		);
		expect(fake.calls()[0]).toMatchObject({
			words: "--user --scope --quiet -p RuntimeMaxSec=2700 --",
			command: expect.stringMatching(
				/session-arbiter\.js prune-markers --spare starter$/,
			),
			sid: "",
			job: "",
			owner: "starter",
		});
	});
});
