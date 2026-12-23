// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { freshSandbox } from "./arbiter-testkit.ts";
import { denyOf } from "./decision-testkit.ts";
import { buildToolCall, runCore, splitCheckout } from "./guard-core-testkit.ts";
import { fakeKitContext } from "./kit-context-fake.ts";
import { gitTrimmedIn } from "./repo-tree-testkit.ts";
import { readRuleText } from "./rule-text.js";
import { storePath } from "./test-pass-marker.js";
import { fakeTreePorts } from "./tree-ports-fake.ts";
import { buildNarrowedCertificateIn } from "./unasked-rerun-fixture.ts";
import { decide } from "./unasked-rerun-guard.js";

interface Verdict {
	deny?: string;
	note?: string;
	why?: string;
	unread?: string;
}
interface JudgeInput {
	sessionId: string;
	cwd: string;
	command: string;
}
interface InFlightRun {
	pid: number;
	startedAt: number;
	command: string;
	lane: "touched" | "named" | "changed" | "full" | "shared";
}

const docPath = (name: string) => `/core/docs/${name}`;
const UNASKED_RULE_FALLBACK =
	"An unasked re-run is refused once a session; the rule could not be read from /core/docs/agents/rules/unasked-rerun.txt. Restore that file from origin/main, or revert the change that removed it, then read it before doing anything else.";
const readCheckoutRuleText = (id: string) =>
	readRuleText(id, path.resolve(__dirname, "..", ".."));

const CWD = "/work";
const SID = "sess-815";
const JUDGE_DENY = "Not run: what this run would test is already attested.";
const RULE = readCheckoutRuleText("unasked-rerun");

let calls: JudgeInput[];
let trees: string[];
let logged: [string, string | undefined][];
let asked: string[];

function run(
	command: string,
	{
		answer = { deny: JUDGE_DENY },
		sessionId = SID,
		ruleText = readCheckoutRuleText,
		vars = {},
		inFlight = [],
	}: {
		inFlight?: InFlightRun[] | null | Error;
		answer?: Verdict | Error;
		sessionId?: string;
		ruleText?: (id: string) => string;
		vars?: Record<string, string>;
	} = {},
) {
	return decide(
		command,
		fakeKitContext({
			cwd: CWD,
			fallbackCwd: CWD,
			vars,
			isDir: () => true,
			log: (what: string, detail?: string) => logged.push([what, detail]),
			session: sessionId,
			ruleText,
			docPath,
			tree: () => fakeTreePorts({}),
			inFlight: (session: string) => {
				asked.push(session);
				if (inFlight instanceof Error) throw inFlight;
				return inFlight;
			},
			judge: (input: JudgeInput, tree: string) => {
				calls.push(input);
				trees.push(tree);
				if (answer instanceof Error) throw answer;
				return answer;
			},
		}),
	);
}

const REFUSED = { deny: `${JUDGE_DENY}\n\n${RULE}` };

beforeEach(() => {
	calls = [];
	trees = [];
	logged = [];
	asked = [];
});

describe("a bare test run is judged", () => {
	it.each([
		["npm run test", "npm run test"],
		["npm test", "npm test"],
		["npm run test:changed", "npm run test:changed"],
		["npm run test --", "npm run test --"],
		["npm run test -- --queue", "npm run test -- --queue"],
		["npm run test --queue", "npm run test --queue"],
		["npm run test:changed -- --queue", "npm run test:changed -- --queue"],
		['npm run test "--queue"', 'npm run test "…"'],
		['npm run "test"', 'npm run "…"'],
		["timeout 600 npm run test", "timeout 600 npm run test"],
		["npm run -s test", "npm run -s test"],
		["npm run test --silent", "npm run test --silent"],
		["npm test -s -- --queue", "npm test -s -- --queue"],
		["npm run test -- --", "npm run test -- --"],
	])("%s, handing the judge the segment as typed", (command, segment) => {
		expect(run(command)).toEqual(REFUSED);
		expect(calls).toEqual([{ sessionId: SID, cwd: CWD, command: segment }]);
		expect(logged).toEqual([]);
	});

	it.each([
		["npm run test 2>&1 | tail -20", "piped, with a redirection"],
		["npm run test > out.txt", "redirected to a file"],
		["env FOO=1 npm test", "behind env"],
	])("%s (%s)", (command) => {
		expect(run(command)).toEqual(REFUSED);
		expect(calls).toHaveLength(1);
	});

	it("in the directory its launcher moves to (#5075)", () => {
		expect(run("env -C /work/sub npm run test")).toEqual(REFUSED);
		expect(calls.map((c) => c.cwd)).toEqual(["/work/sub"]);
	});

	it("in the directory a leading cd moves to", () => {
		expect(run("cd /work/sub && npm run test")).toEqual(REFUSED);
		expect(calls).toEqual([
			{ sessionId: SID, cwd: "/work/sub", command: "npm run test" },
		]);
	});

	it("with the session's tree, whose HEAD and own work it judges (#4242)", () => {
		run("npm run test");
		expect(trees).toEqual(["/repo"]);
	});

	it("in no directory where the walk cannot know it, leaving the judge to skip the checkout test", () => {
		run("cd $NOWHERE && npm run test");
		expect(calls.map((c) => c.cwd)).toEqual([""]);
	});

	it("once, on the first bare segment of a compound command", () => {
		run("npm run test -- a.test.ts && npm test && npm run test:changed");
		expect(calls.map((c) => c.command)).toEqual(["npm test"]);
	});
});

describe("never judged", () => {
	it.each([
		["npm run test -- a.test.ts", "a filtered run"],
		["npm run test -- -t widget", "a name filter"],
		["npm run test -- --full=suite-edit", "a --full= run"],
		["npm run test -- --queue a.test.ts", "a queued filtered run"],
		["npm run test -- --queue --full=suite-edit", "a queued --full= run"],
		["npm run test:py", "another suite's script"],
		["npm run test:watch", "the watcher"],
		["npm run lint", "a script that is no suite"],
		["npm test a.test.ts", "a file named with no --"],
		["node scripts/run-vitest.js", "the runner launched directly"],
		[
			"npm --prefix ../other run test",
			"a run in another package, where the same `npm run test` here is judged (#6065)",
		],
		[
			"npm --workspace=pkg test",
			"a run in a workspace, where the same `npm test` here is judged (#6065)",
		],
		[
			"npm run test --workspaces",
			"a run across the workspaces, where the same `npm run test` here is judged (#6065)",
		],
		["echo npm run test", "a command merely naming it"],
	])("%s (%s)", (command) => {
		expect(run(command)).toBeNull();
		expect(calls).toEqual([]);
		expect(logged).toEqual([]);
	});

	it("a payload with no session id, silently", () => {
		expect(run("npm run test", { sessionId: "" })).toBeNull();
		expect(calls).toEqual([]);
		expect(logged).toEqual([]);
	});
});

describe("while the session's own touched run is still in flight (#5716)", () => {
	const At = Date.parse("2026-11-24T10:00:00.000Z");
	const buildTouched = (pid: number, at = At): InFlightRun => ({
		pid,
		startedAt: at,
		command: "npm run test -- --queue",
		lane: "touched",
	});

	it("refuses a bare run before judging certificates, naming the run and saying to wait for its notification", () => {
		expect(run("npm run test", { inFlight: [buildTouched(4242)] })).toEqual({
			deny: "Not run: this session's own touched test run is still in flight — PID 4242, started 2026-11-24T10:00:00.000Z, `npm run test -- --queue`. A second bare run reads the same files and repeats it. Wait for that run's notification, which brings its verdict, and act on that (#5716).",
		});
		expect(asked).toEqual([SID]);
		expect(calls).toEqual([]);
	});

	it("names every touched run the session holds", () => {
		const out = run("npm run test", {
			inFlight: [buildTouched(11), buildTouched(12, At + 60_000)],
		});
		expect(denyOf(out)).toContain(
			"touched test runs are still in flight — PID 11, started 2026-11-24T10:00:00.000Z, `npm run test -- --queue`; PID 12, started 2026-11-24T10:01:00.000Z",
		);
		expect(denyOf(out)).toContain("Wait for each run's notification");
	});

	it.each([
		["a named", "named"],
		["a --full", "full"],
		["a --shared", "shared"],
		["a changed-selection", "changed"],
	] as const)("judges as before beside %s run in flight", (_name, lane) => {
		expect(
			run("npm run test", { inFlight: [{ ...buildTouched(7), lane }] }),
		).toEqual(REFUSED);
		expect(calls).toHaveLength(1);
	});

	it("judges as before where the reader finds no live run, a dead pid or another session's place among them", () => {
		expect(run("npm run test", { inFlight: [] })).toEqual(REFUSED);
		expect(calls).toHaveLength(1);
		expect(logged).toEqual([]);
	});

	it.each([
		[null, "the run records would not read"],
		[new Error("EACCES"), "the in-flight reader threw: EACCES"],
	])(
		"allows past the in-flight check and logs where the queue cannot be read (%s)",
		(inFlight, why) => {
			expect(run("npm run test", { inFlight, answer: {} })).toBeNull();
			expect(calls).toHaveLength(1);
			expect(logged).toEqual([
				[
					"could not read the session's in-flight test runs — a bare test run allowed without the in-flight check (#5716)",
					why,
				],
			]);
		},
	);

	it("never reads the queue for a run that is not bare", () => {
		expect(
			run("npm run test -- a.test.ts", { inFlight: [buildTouched(4242)] }),
		).toBeNull();
		expect(asked).toEqual([]);
	});
});

describe("the verdict, spent", () => {
	it("allows silently where the judge finds no repeat", () => {
		expect(run("npm run test", { answer: {} })).toBeNull();
		expect(logged).toEqual([]);
	});

	it("allows and logs why where the judge could not judge (mantahostels#103 §6)", () => {
		expect(
			run("npm run test", { answer: { why: "ledger unreadable" } }),
		).toBeNull();
		expect(logged).toEqual([
			[
				"could not judge whether certificates attest HEAD — a bare test run allowed unjudged",
				"ledger unreadable",
			],
		]);
	});

	it("allows and logs where the judge throws, as the bash guard's child answered", () => {
		expect(run("npm run test", { answer: new Error("boom") })).toBeNull();
		expect(logged).toEqual([
			[
				"could not judge whether certificates attest HEAD — a bare test run allowed unjudged",
				"the judge threw: boom",
			],
		]);
	});

	it("logs own work unread beside an allow (#1218)", () => {
		expect(run("npm run test", { answer: { unread: "no ledger" } })).toBeNull();
		expect(logged).toEqual([
			[
				"own work unreadable — the re-run judged on all of HEAD (#1218)",
				"no ledger",
			],
		]);
	});

	it("allows where the judge says it could not judge, whatever else it says", () => {
		expect(
			run("npm run test", { answer: { deny: JUDGE_DENY, why: "w" } }),
		).toBeNull();
	});

	it("logs own work unread before why where the judge gives both", () => {
		run("npm run test", { answer: { unread: "u", why: "w" } });
		expect(logged.map(([, d]) => d)).toEqual(["u", "w"]);
	});

	it("logs own work unread beside a refusal", () => {
		expect(
			run("npm run test", { answer: { deny: JUDGE_DENY, unread: "u" } }),
		).toEqual(REFUSED);
		expect(logged).toEqual([
			["own work unreadable — the re-run judged on all of HEAD (#1218)", "u"],
		]);
	});

	it("refuses and logs a refusal the judge could not record (#810)", () => {
		expect(
			run("npm run test", {
				answer: { deny: JUDGE_DENY, note: "log unwritable" },
			}),
		).toEqual(REFUSED);
		expect(logged).toEqual([
			[
				"a refusal went unrecorded — the post-change count (#810) undercounts",
				"log unwritable",
			],
		]);
	});

	it("carries the whole rule after the judge's text", () => {
		const out = run("npm run test");
		expect(denyOf(out)).toContain(
			"AN UNASKED RE-RUN IS REFUSED ONCE A SESSION",
		);
		expect(denyOf(out)?.startsWith(`${JUDGE_DENY}\n\n`)).toBe(true);
	});

	it("points the push at the lander's full suite (#6740)", () => {
		const out = run("npm run test");
		expect(denyOf(out)).toContain(
			"Push once the work is committed; the lander runs the full suite.",
		);
	});

	it("still refuses where the rule cannot be read, naming the fragment's file", () => {
		const out = run("npm run test", {
			ruleText: () => {
				throw new Error("no store");
			},
		});
		expect(out).toEqual({ deny: `${JUDGE_DENY}\n\n${UNASKED_RULE_FALLBACK}` });
		expect(logged).toEqual([]);
	});
});

describe("from a session in a linked worktree, the certificates are the main checkout's (#4274)", () => {
	let at: { main: string; worktree: string };
	let head: string;
	freshSandbox((sb) => {
		at = splitCheckout(path.join(sb.dir, "split"));
		gitTrimmedIn(at.main, "update-ref", "refs/remotes/origin/main", "HEAD");
		fs.writeFileSync(path.join(at.worktree, "a.js"), "a.js\n");
		gitTrimmedIn(at.worktree, "add", "--", "a.js");
		gitTrimmedIn(
			at.worktree,
			"-c",
			"user.email=t@t",
			"-c",
			"user.name=t",
			"commit",
			"-q",
			"-m",
			"c",
		);
		head = gitTrimmedIn(at.worktree, "rev-parse", "HEAD");
	});

	const certify = (root: string) => {
		fs.mkdirSync(path.dirname(storePath(root)), { recursive: true });
		fs.writeFileSync(
			storePath(root),
			`${JSON.stringify(buildNarrowedCertificateIn(at.worktree, head, ["a.js"], "RUN-A"))}\n`,
		);
	};
	const rerun = () =>
		runCore(
			"guard-unasked-rerun",
			buildToolCall("Bash", { command: "npm run test" }),
			{ root: at.main, worktree: at.worktree },
		);

	it("refuses the worktree's attested HEAD on the main checkout's certificate", () => {
		certify(at.main);
		expect(rerun().output?.permissionDecision).toBe("deny");
	});

	it("allows it over an uncommitted edit no ledger records, which that certificate did not test (#8432)", () => {
		certify(at.main);
		fs.writeFileSync(path.join(at.worktree, "a.js"), "edited\n");
		expect(rerun().output).toBeNull();
	});

	it("allows it where only the worktree's own store holds the certificate", () => {
		certify(at.worktree);
		const r = rerun();
		expect(r.output).toBeNull();
		expect(r.logs.join("\n")).not.toContain("could not judge");
	});
});
