// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readBudgetNotice } from "./budget-notice.mts";
import { appendGateRun, gateRunLogPath } from "./gate-seat.js";
import { defineTemplate, mkScratchDir } from "./git-fixture.ts";
import { noop } from "./noop.js";
import { BUDGET_RULE } from "./refill-budget.js";
import { updateState } from "./refill-state.js";

const template = defineTemplate((dir) => {
	const git = (...args: string[]) => execFileSync("git", args, { cwd: dir });
	git("init", "-q", "-b", "main");
	git("config", "user.email", "test@example.com");
	git("config", "user.name", "test");
	fs.mkdirSync(path.join(dir, ".claude"));
	fs.writeFileSync(
		path.join(dir, ".claude", "workflow-core.json"),
		JSON.stringify({ commands: { test: "npm run test" } }),
	);
	git("commit", "-q", "--allow-empty", "-m", "one");
	git("update-ref", "refs/remotes/origin/main", "HEAD");
});

let tmp: string;
let root: string;

const buildLaunch = (over: object = {}) => ({
	root,
	issues: [42],
	prompt: "/implement 42",
	seat: path.join(root, "seat"),
	jobId: "job42",
	sessionId: "looped",
	launchedAt: Date.now() - 3_600_000,
	finishedAt: null,
	...over,
});

const record = (session: string, outcomes: ("red" | "pass")[]) =>
	outcomes.forEach((outcome, i) => {
		appendGateRun(gateRunLogPath(root), {
			at: new Date(Date.now() - (outcomes.length - i) * 60_000).toISOString(),
			repo: path.basename(root),
			tree: "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
			command: "npm run test",
			session,
			ticket: 42,
			waitS: 0,
			runS: 60,
			wallS: 60,
			outcome,
			peakTreeMb: 0,
		});
	});

beforeEach(() => {
	tmp = mkScratchDir("budget-notice-");
	root = template.instantiate(path.join(tmp, "repo"));
	const refill = path.join(tmp, "refill");
	fs.mkdirSync(refill);
	vi.stubEnv("WFC_REFILL_DIR", refill);
});
afterEach(() => {
	vi.unstubAllEnvs();
	fs.rmSync(tmp, { recursive: true, force: true });
});

describe("readBudgetNotice (#8498)", () => {
	it("gives a session the loop launched its count and both limits", () => {
		updateState((s) => ({ ...s, launches: [buildLaunch()] }), noop);
		record("looped", ["red", "pass", "red", "red"]);
		const notice = readBudgetNotice("looped", noop);
		expect(notice).toContain(
			`${BUDGET_RULE.streakLimit} failed whole-suite gate runs in a row, or ${BUDGET_RULE.backstopRuns} whole-suite gate runs in all`,
		);
		expect(notice).toContain("Counted so far: 2 failed in a row, 4 in all");
	});

	it("says why where the checkout declares no suite to count", () => {
		fs.rmSync(path.join(root, ".claude", "workflow-core.json"));
		updateState((s) => ({ ...s, launches: [buildLaunch()] }), noop);
		record("looped", ["red"]);
		expect(readBudgetNotice("looped", noop)).toContain(
			"Its count is not judged: its checkout declares no commands.test",
		);
	});

	it("gives the limits and says the count is not judged where the gate-run log will not read", () => {
		updateState((s) => ({ ...s, launches: [buildLaunch()] }), noop);
		fs.mkdirSync(String(gateRunLogPath(root)), { recursive: true });
		expect(readBudgetNotice("looped", noop)).toMatch(
			/failed whole-suite gate runs in a row.+Its count is not judged: no gate-run record of it reads/,
		);
	});

	it("gives nothing to a session the loop did not launch, one it has finished with, or none", () => {
		updateState(
			(s) => ({
				...s,
				launches: [
					buildLaunch(),
					buildLaunch({
						jobId: "job7",
						sessionId: "over",
						finishedAt: Date.now(),
					}),
				],
			}),
			noop,
		);
		for (const session of ["mine", "over"]) record(session, ["red"]);
		expect(
			["mine", "over", null].map((s) => readBudgetNotice(s, noop)),
		).toEqual([null, null, null]);
	});
});
