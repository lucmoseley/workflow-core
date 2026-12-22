// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
	type Files,
	PLANTED_BASE,
	ROW_FIXTURES,
} from "./lib/check-in-process-row-fixture.ts";
import { mkScratchDir } from "./lib/git-fixture.ts";
import { dispatch } from "./lib/precommit-dispatch.js";
import { computed, factsAt, load } from "./lib/precommit-dispatch-ports.js";
import { buildRepoPorts, ROOT } from "./lib/precommit-gate-testkit.ts";
import { GATES } from "./lib/precommit-gates.js";
import { openRowPool } from "./lib/precommit-row-pool.mts";

const RANGE = GATES.filter((row) => !row.perCommit);
const REPLACES_WHAT_CONTEXT_BUDGET_MEASURES = "injector-margin";
const TOGETHER = RANGE.filter(
	(row) => row.id !== REPLACES_WHAT_CONTEXT_BUDGET_MEASURES,
);

let parent: string;
let repo: string;
const was = process.cwd();
beforeEach(() => {
	parent = mkScratchDir("dispatch-planted-");
	repo = path.join(parent, "repo");
	fs.mkdirSync(repo);
	process.chdir(repo);
	vi.stubEnv("CLAUDE_PROJECT_DIR", repo);
	vi.stubEnv("WFC_PLUGIN_ROOT", ROOT);
	vi.stubEnv("WFC_CITATION_BASELINE", "HEAD");
	vi.stubEnv("WFC_NOW", new Date().toISOString());
});
afterEach(() => {
	process.chdir(was);
	vi.unstubAllEnvs();
	fs.rmSync(parent, { recursive: true, force: true });
});

const git = (...args: string[]) =>
	execFileSync("git", args, { cwd: repo, encoding: "utf8" });

const writeAll = (files: Files) => {
	for (const [rel, body] of Object.entries(files)) {
		const at = path.join(repo, rel);
		fs.mkdirSync(path.dirname(at), { recursive: true });
		fs.writeFileSync(at, body);
	}
};

const ownNames = (id: string, files: Files = {}): Files =>
	Object.fromEntries(
		Object.entries(files).map(([rel, body]) => [
			rel.replace(/\/([a-d])(\.test\.ts|\.js|\.ts)$/, `/$1-${id}$2`),
			body,
		]),
	);

function plant(ids: string[], base: Files) {
	git("init", "-q", "-b", "main");
	git("config", "user.email", "fixture@example.invalid");
	git("config", "user.name", "fixture");
	const each = (pick: (id: string) => Files | undefined) => {
		for (const id of ids) writeAll(ownNames(id, pick(id)));
	};
	each((id) => ROW_FIXTURES[id]?.fault?.inherited);
	writeAll(base);
	git("add", "-A", "-f");
	git("commit", "-qm", "init");
	each((id) => ROW_FIXTURES[id]?.fault?.added);
	each((id) => ROW_FIXTURES[id]?.planted);
	git("add", "-A", "-f");
}

const settle = (text: string) =>
	text
		.replace(/[\w-]+-\w{6}\/(tree-\w{6}|tree)/g, "<tree>")
		.replace(/^\s+at .*\n/gm, "")
		.replace(/introduced \S+ ago, .*? grace left/g, "introduced <age>");

const buildPoolLessDirectLines = (pool: ReturnType<typeof openRowPool>) => ({
	atOnce: pool.atOnce,
	run: async (row: { id: string }) => ({ ...(await pool.run(row)), heard: [] }),
});

async function judge(
	rows: typeof GATES,
	apart?: ReturnType<typeof openRowPool>,
) {
	const said: string[] = [];
	const exits: [string, number][] = [];
	const exit = await dispatch({
		rows,
		gates: "range",
		ports: {
			...buildRepoPorts(repo, {
				fact: factsAt(repo, (fd, text) => said.push(`[${fd}] ${text}`)),
				computed,
				load: load as Parameters<typeof dispatch>[0]["ports"]["load"],
				write: (fd: number, text: string) => said.push(`[${fd}] ${text}`),
				ran: (row, _ms, code) => exits.push([row.id, code]),
			}),
			...(apart && { apart: buildPoolLessDirectLines(apart) }),
		},
	});
	return { exit, exits, said: settle(said.join("")) };
}

async function judgeBothWays(rows: typeof GATES) {
	const before = git("status", "--porcelain=v2", "--untracked-files=all");
	const inOrder = await judge(rows);
	const pool = openRowPool();
	try {
		expect(await judge(rows, pool)).toEqual(inOrder);
	} finally {
		pool.end();
	}
	expect(git("status", "--porcelain=v2", "--untracked-files=all")).toBe(before);
	return inOrder;
}

it("gives every content check's planted fault the same verdict and output side by side as in order (#5171)", async () => {
	plant(
		TOGETHER.map((row) => row.id),
		PLANTED_BASE,
	);

	const { exit, exits } = await judgeBothWays(GATES);

	expect(exit).toBe(1);
	expect(
		exits.filter(([id]) => id !== REPLACES_WHAT_CONTEXT_BUDGET_MEASURES),
	).toEqual(TOGETHER.map((row) => [row.id, 1]));
}, 120_000);

it("gives injector-margin's planted fault the same verdict and output both ways (#5171)", async () => {
	plant([REPLACES_WHAT_CONTEXT_BUDGET_MEASURES], {});

	const { exits } = await judgeBothWays(
		GATES.filter((row) => row.id === REPLACES_WHAT_CONTEXT_BUDGET_MEASURES),
	);

	expect(exits).toEqual([[REPLACES_WHAT_CONTEXT_BUDGET_MEASURES, 1]]);
}, 120_000);
