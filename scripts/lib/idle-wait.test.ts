// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import core from "./arbiter-core.js";
import { freshSandbox } from "./arbiter-testkit.ts";
import { buildToolCall, runCore } from "./guard-core-testkit.ts";
import { buildHostPorts } from "./wait-loop-host.mts";

const SESSION = "5741e77c-2579-46ad-9659-199f8ce47653";
const OWN = "b6e616da7c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f";
const OUTPUT = `/tmp/claude-1000/-home-u-app--claude-worktrees-w1/${SESSION}/tasks/b9mq75wvg.output`;
const PLUGIN =
	"/home/u/.claude/plugins/cache/workflow-core/workflow-core/4.6.0/scripts";

let root: string;
freshSandbox((sb) => {
	root = fs.realpathSync(sb.dir);
});

beforeEach(() => {
	const file = core.paths.commitLedger(SESSION, root);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, `${OWN}\n`);
});

const JOB = { CLAUDE_JOB_DIR: "/home/u/.claude/jobs/5741e77c" };

const reasonFor = (
	command: string,
	env: Record<string, string> = JOB,
	top: Record<string, unknown> = {},
): string | null => {
	const { output } = runCore(
		"guard-wait-loop",
		buildToolCall("Bash", { command }, { session_id: SESSION, ...top }),
		{ root, env: { CLAUDE_JOB_DIR: "", ...env } },
	);
	return output?.permissionDecision === "deny"
		? String(output.permissionDecisionReason)
		: null;
};

const ANCESTRY =
	"for i in $(seq 1 19); do git fetch -q origin main; git merge-base --is-ancestor b6e616da7c origin/main && { echo ON-MAIN; break; }; sleep 30; done; node scripts/landing-status.js 2>&1 | sed -n 2,5p";

describe("a background job's poll for its own queued commit is refused (#8307)", () => {
	it.each([
		["the hand-written ancestry loop", ANCESTRY],
		[
			"the adopter's spelling, in a shell's own script",
			`timeout 540 bash -c 'until git fetch -q origin main && git merge-base --is-ancestor b6e616da origin/main; do node ${PLUGIN}/landing-status.js 2>&1 | grep -q "^dropped" && { echo DROPPED; exit 3; }; sleep 20; done; echo LANDED'`,
		],
		[
			"HEAD, with no sha written",
			"until git merge-base --is-ancestor HEAD origin/main; do sleep 20; done",
		],
		[
			"a sha held in a variable",
			'c=b6e616da7c; timeout 500 bash -c "until git merge-base --is-ancestor $c origin/main; do sleep 20; done"',
		],
		[
			"a quoted ref",
			'for i in $(seq 1 18); do git merge-base --is-ancestor HEAD "origin/main" && break; sleep 30; done',
		],
		[
			"its own HEAD, beside another commit's sha",
			"for i in $(seq 1 18); do git merge-base --is-ancestor HEAD origin/main && break; sleep 30; done; git log --oneline ca1cc3fe66 -1",
		],
		[
			"the fetched head",
			"for i in $(seq 1 18); do git fetch -q origin main; git merge-base --is-ancestor HEAD FETCH_HEAD && break; sleep 30; done",
		],
		[
			"the ref's full name",
			'until git merge-base --is-ancestor "$(git rev-parse HEAD)" refs/remotes/origin/main; do sleep 20; done',
		],
		[
			"a loop over landing-status.js",
			`for i in $(seq 1 19); do s=$(node scripts/landing-status.js 2>&1 | head -1); case "$s" in landed:*) break;; esac; sleep 30; done`,
		],
		[
			"an undeclared --wait",
			`timeout 540 node ${PLUGIN}/landing-status.js --wait 2>&1 | tail -5`,
		],
		[
			"an undeclared --wait chained on the land",
			"node scripts/session-checkout.js land 2>&1 | tail -4 && node scripts/landing-status.js --wait 2>&1 | tail -4",
		],
	])("%s", (_name, command) => {
		const reason = reasonFor(command);
		expect(reason).toContain(
			"waits for its own queued commits to reach `main`",
		);
		expect(reason).toContain("end on `result:`");
		expect(reason).toContain('--wait --for "<that step>"');
	});

	it("names scripts of the guard's own tree, which an older worktree's copies may lack", () => {
		const [, script = ""] =
			/node (\S+landing-status\.js) --wait --for/.exec(
				reasonFor(ANCESTRY) ?? "",
			) ?? [];
		expect(path.isAbsolute(script)).toBe(true);
		expect(fs.existsSync(script)).toBe(true);
	});

	it("passes a literal sha where the commit ledger will not read, and logs it", () => {
		const said: string[] = [];
		const { readOwnCommits } = buildHostPorts({
			root,
			log: (what: string) => said.push(what),
		} as unknown as Parameters<typeof buildHostPorts>[0]);
		const file = core.paths.commitLedger(SESSION, root);
		fs.rmSync(file);
		fs.mkdirSync(file);
		expect(readOwnCommits(SESSION)).toEqual([]);
		expect(said.join()).toContain("commit ledger unreadable");
		expect(reasonFor(ANCESTRY)).toBeNull();
	});

	it("names its rule", () => {
		expect(reasonFor(ANCESTRY)).toContain(
			"A BACKGROUND JOB NEVER ENDS ITS TURN",
		);
	});
});

describe("a landing wait that passes", () => {
	it.each([
		[
			"a job's wait whose next step needs main",
			'timeout 540 node scripts/landing-status.js --wait --for "cut the release from main" 2>&1 | tail -5',
		],
		[
			"another session's commit",
			"for i in $(seq 1 18); do git merge-base --is-ancestor ce4e232d9 origin/main && break; sleep 30; done",
		],
		[
			"another session's commit, quoted or in a variable",
			'c="ce4e232d9"; for i in 1 2; do git merge-base --is-ancestor "$c" origin/main && git merge-base --is-ancestor "ce4e232d9" origin/main && break; sleep 30; done; git show b6e616da7c',
		],
		["one reading of the status", "node scripts/landing-status.js | tail -4"],
		[
			"one ancestry check beside an unrelated loop",
			"until [ -f out.csv ]; do sleep 5; done; git merge-base --is-ancestor HEAD origin/main",
		],
		[
			"a commit message that quotes the wait",
			'git commit -m "say landing-status.js --wait needs a step"',
		],
	])("%s", (_name, command) => {
		expect(reasonFor(command)).toBeNull();
	});

	it.each([
		["the loop", ANCESTRY],
		["--wait", "node scripts/landing-status.js --wait"],
	])("an interactive session's: %s", (_name, command) => {
		expect(reasonFor(command, {})).toBeNull();
	});
});

const FIXED = `sleep 240; wc -c ${OUTPUT}; ps -eo etime,args | grep "[p]ytest -n" | head -3`;

describe("a sleep or poll on a background task's output file is refused (#8307)", () => {
	it.each([
		["a fixed sleep, then a read", FIXED],
		[
			"a counted loop on the file",
			`for i in $(seq 1 55); do grep -q "^exit=" ${OUTPUT} && break; sleep 10; done; cat ${OUTPUT}`,
		],
		[
			"the file in a variable",
			`f=${OUTPUT}; for i in $(seq 1 55); do grep -q "FAIL" "$f" && break; sleep 10; done; tail -5 $f`,
		],
		["a quoted path", `sleep 60 && tail -8 "${OUTPUT}"`],
	])("%s", (_name, command) => {
		const job = reasonFor(command);
		expect(job).toContain("This sleeps on a background task's output file");
		expect(job).toMatch(/in-flight-runs\.js wait <its output file>/);
		const interactive = reasonFor(command, {});
		expect(interactive).toContain(
			"the completion notification wakes the session",
		);
		expect(interactive).not.toContain("in-flight-runs.js");
	});

	it("hands a subagent the foreground wait, since no notification wakes it", () => {
		expect(reasonFor(FIXED, {}, { agent_id: "a1" })).toContain(
			"in-flight-runs.js wait <its output file>",
		);
	});
});

describe("a wait on a computation that passes", () => {
	it.each([
		[
			"an adopter's own result file",
			`timeout 540 bash -c 'until grep -qE "^(PASS|FAIL)" .claude/tmp/calib-43a2bb94.txt || grep -q "exit\\|Error" .claude/tmp/calib-err-43a2bb94.txt; do sleep 30; done'; tail -3 .claude/tmp/calib-43a2bb94.txt; node ${PLUGIN}/landing-status.js 2>&1 | tail -2`,
		],
		[
			"an adopter's process, its output read after",
			`for i in $(seq 1 50); do kill -0 3429397 2>/dev/null || break; sleep 10; done; tail -5 ${OUTPUT}`,
		],
		["an adopter's own tasks folder", "sleep 30; cat data/tasks/fit.output"],
		[
			"another session's task, which wakes nobody here",
			`sleep 60; tail -3 ${OUTPUT.replace(SESSION, "0c938fbf-f82e-4e7f-8f3e-593c2efd3e5c")}`,
		],
		["the job wrapper's wait", "scripts/bg-run.sh wait suspects 540"],
		["a read with no sleep", `tail -20 ${OUTPUT}`],
		["the task wait", `node scripts/in-flight-runs.js wait ${OUTPUT}`],
	])("%s", (_name, command) => {
		expect(reasonFor(command)).toBeNull();
		expect(reasonFor(command, {})).toBeNull();
	});
});
