// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildGraph, readHeldFiles } from "./conflict-graph.js";
import { defineTemplate, mkScratchDir } from "./git-fixture.ts";
import { readQueueHolders } from "./queue-holders.mts";

let base: string;
let work: string;
let reader: string;

const gitIn = (cwd: string, ...args: string[]) =>
	execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], {
		cwd,
		encoding: "utf8",
	}).trim();

const commitIn = (at: string, file: string, message: string) => {
	fs.appendFileSync(path.join(at, file), `${message}\n`);
	gitIn(at, "add", "-A");
	gitIn(at, "commit", "-qm", message);
};

const repos = defineTemplate((root) => {
	const at = path.join(root, "work");
	gitIn(root, "init", "-q", "--bare", "-b", "main", "remote.git");
	gitIn(root, "init", "-q", "-b", "main", "work");
	gitIn(at, "remote", "add", "origin", "../remote.git");
	commitIn(at, "a.txt", "Start");
	gitIn(at, "push", "-q", "origin", "main");
	gitIn(root, "clone", "-q", "remote.git", "reader");
	gitIn(
		path.join(root, "reader"),
		"remote",
		"set-url",
		"origin",
		"../remote.git",
	);
});

const commit = (file: string, message: string) => commitIn(work, file, message);

const push = (ref: string) =>
	gitIn(work, "push", "-q", "origin", `HEAD:refs/heads/${ref}`);

const held = () => {
	const r = readQueueHolders(reader);
	if (!r.ok) throw new Error(r.why);
	return r.files;
};

beforeEach(() => {
	base = mkScratchDir("queue-holders-");
	repos.instantiate(base);
	work = path.join(base, "work");
	reader = path.join(base, "reader");
	vi.stubEnv("CLAUDE_CONFIG_DIR", base);
	vi.stubEnv("CLAUDE_PROJECT_DIR", reader);
});

afterEach(() => {
	fs.rmSync(base, { recursive: true, force: true });
});

describe("readQueueHolders (#7301)", () => {
	it("holds each non-stamp path an unlanded queue ref changes from its merge-base, named by the ref and its subjects' trailing ticket", () => {
		gitIn(work, "checkout", "-qb", "implement-12-abc");
		commit("b.txt", "Revert #30's guard (#12)\n\nRuled at #31.");
		commit("CLAUDE.md", "Note it (#12)");
		gitIn(work, "checkout", "-q", "main");
		commit("c.txt", "Move main on");
		push("main");
		gitIn(work, "checkout", "-q", "implement-12-abc");
		gitIn(work, "merge", "-q", "--no-edit", "main");
		push("queue/implement-12-abc");
		expect(held()).toEqual([
			{
				path: "b.txt",
				sessionId: null,
				session: "queue/implement-12-abc (#12)",
				tickets: [12],
			},
		]);
	});

	it("holds nothing for a ref main already holds", () => {
		gitIn(work, "checkout", "-qb", "implement-12-abc");
		commit("b.txt", "Fix the thing (#12)");
		push("main");
		push("queue/implement-12-abc");
		expect(held()).toEqual([]);
	});

	it("holds nothing for a dropped ref, whose re-land is a fresh candidate", () => {
		gitIn(work, "checkout", "-qb", "implement-12-abc");
		commit("b.txt", "Fix the thing (#12)");
		push("dropped/implement-12-abc");
		expect(held()).toEqual([]);
	});

	it("still holds for a ref enqueued again at its dropped tip", () => {
		gitIn(work, "checkout", "-qb", "implement-12-abc");
		commit("b.txt", "Fix the thing (#12)");
		push("dropped/implement-12-abc");
		push("queue/implement-12-abc");
		expect(held().map((f) => f.path)).toEqual(["b.txt"]);
	});

	it("rules out another ticket on the ref's file in the graph, but not the ticket it carries", () => {
		gitIn(work, "checkout", "-qb", "implement-12-abc");
		commit("b.txt", "Fix the thing (#12)");
		push("queue/implement-12-abc");
		const queued = readQueueHolders(reader);
		const listed = { why: "not read in this test" };
		const graph = buildGraph({
			candidates: [12, 13].map((number) => ({
				number,
				writeSet: ["b.txt"],
				source: "band-read",
				sizeBand: null,
				unrevalidated: false,
			})),
			held: readHeldFiles(listed, null, queued),
		});
		expect(graph.inFlight).toEqual([
			{
				candidate: 13,
				paths: ["b.txt"],
				session: "queue/implement-12-abc (#12)",
				sessionId: null,
			},
		]);
	});

	it("says why where the remote cannot be read", () => {
		gitIn(reader, "remote", "set-url", "origin", "../gone.git");
		const r = readQueueHolders(reader);
		expect(r).toEqual({ ok: false, why: expect.stringMatching(/gone\.git/) });
	});
});
