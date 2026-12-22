// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { assert, describe, expect, it } from "vitest";
import {
	buildLiveHolder,
	freshSandbox,
	issueClaims,
	readGhCalls,
	store,
} from "./lib/arbiter-testkit.ts";
import { BASH_OUTPUT_MAX_CHARS } from "./lib/bash-output-cap.mts";
import { stubGhScript } from "./lib/gh-stub.ts";
import { writeHeadlessRun } from "./lib/headless-runs-testkit.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { owedFile } from "./lib/rulings-paths.mts";
import { runInProcess } from "./lib/run-in-process.js";
import { shellQuote } from "./lib/sh-quote.mts";

const SCRIPT = path.resolve(__dirname, "claim-issue.js");
const ME = "sess-me";

const sb = freshSandbox((s) => {
	fs.mkdirSync(path.join(s.repo, ".claude"), { recursive: true });
	fs.writeFileSync(
		path.join(s.repo, ".claude", "workflow-core.json"),
		JSON.stringify({ contract: 1, founder: "T", tracker: "acme/widgets" }),
	);
});

const serve = (apiPath: string, body: object) => {
	const dir = path.join(sb.dir, "api");
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(
		path.join(dir, apiPath.replaceAll("/", "_")),
		JSON.stringify(body),
	);
};

const buildIssue = (over: object = {}) => ({
	number: 530,
	title: "claim-issue: claim a ticket",
	state: "open",
	labels: [{ name: "takes:implement" }, { name: "kind:ticket" }],
	body: "Ticket body text.",
	parent_issue_url: "https://api.github.com/repos/acme/widgets/issues/528",
	...over,
});

const parent = {
	number: 528,
	title: "Spec: claim, file and resolve",
	state: "open",
	labels: [{ name: "kind:spec" }],
	body: "Parent body text.",
	parent_issue_url: null,
};

const ghStub = () =>
	stubGhScript(
		sb.dir,
		[
			"#!/bin/sh",
			`echo "$*" >> ${shellQuote(path.join(sb.dir, "gh-calls"))}`,
			'if [ "$1" = api ]; then',
			`  f=${shellQuote(path.join(sb.dir, "api"))}/"$(echo "$2" | tr / _)"`,
			'  [ -f "$f" ] && cat "$f" && exit 0',
			'  echo "HTTP 404: Not Found" >&2; exit 1',
			"fi",
			`if [ -f ${shellQuote(path.join(sb.dir, "assign-fails"))} ]; then echo "HTTP 403: no" >&2; exit 1; fi`,
			`case "$*" in *--remove-label*) [ -f ${shellQuote(path.join(sb.dir, "unpark-fails"))} ] && { echo "HTTP 502: down" >&2; exit 1; } ;; esac`,
			"exit 0",
		].join("\n"),
	);

type Row = string | { sessionId: string; kind: string; state: string };

const oracle = (rows: Row[] | null) => {
	const bin = path.join(sb.dir, "claude-agents");
	fs.writeFileSync(
		bin,
		rows === null
			? "#!/bin/sh\necho daemon down >&2\nexit 1\n"
			: `#!/bin/sh\necho ${shellQuote(JSON.stringify(rows.map((r) => (typeof r === "string" ? { sessionId: r } : r))))}\n`,
	);
	fs.chmodSync(bin, 0o755);
	return bin;
};

const envFor = (sessionId: string | null, live: Row[] | null) => {
	const env: NodeJS.ProcessEnv = {
		...process.env,
		...ghStub().env,
		WFC_CLAUDE_BIN: oracle(live),
		CLAUDE_CODE_SESSION_ID: sessionId ?? "",
	};
	if (sessionId === null) delete env.CLAUDE_CODE_SESSION_ID;
	return env;
};

const run = (sessionId: string | null = ME, live: Row[] | null = [ME]) => {
	const r = runInProcess(SCRIPT, ["530"], { env: envFor(sessionId, live) });
	return { status: r.status, stdout: r.stdout, stderr: r.stderr };
};

const assigned = () => readGhCalls(sb).some((c) => c.startsWith("issue edit"));

const readRecords = () =>
	issueClaims
		.readIssueClaims(530)
		.map((e) => e.record.sessionId)
		.sort();

const heldBy = (sessionId: string) =>
	issueClaims.claimIssue(530, { sessionId });

const setUp = () => {
	serve("repos/acme/widgets/issues/530", buildIssue());
	serve("repos/acme/widgets/issues/528", parent);
};

describe("a ticket another session holds", () => {
	it("refuses a live holder with exit 1, naming the session and its claim time, and writes nothing", () => {
		setUp();
		const { record } = heldBy("sess-other");
		assert(record);
		const r = run(ME, [ME, "sess-other"]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("held by live session sess-other");
		expect(r.stderr).toContain(record.claimedAt);
		expect(r.stderr).toContain(
			"Nothing written — take other work, or escalate a frozen holder.",
		);
		expect(readRecords()).toEqual(["sess-other"]);
		expect(assigned()).toBe(false);
	});

	it("claims a ticket held only by a finished session", () => {
		setUp();
		heldBy("sess-gone");
		const r = run(ME, [ME]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("Recorded the arbiter claim");
		expect(readRecords()).toEqual([ME, "sess-gone"].sort());
		expect(assigned()).toBe(true);
	});

	it("claims a ticket whose holder the oracle still lists, but as stopped (#619)", () => {
		setUp();
		heldBy("sess-stopped");
		const r = run(ME, [
			ME,
			{ sessionId: "sess-stopped", kind: "background", state: "stopped" },
		]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("Recorded the arbiter claim");
		expect(readRecords()).toEqual([ME, "sess-stopped"].sort());
		expect(assigned()).toBe(true);
	});

	it("still refuses a holder the oracle lists as working", () => {
		setUp();
		heldBy("sess-busy");
		const r = run(ME, [
			ME,
			{ sessionId: "sess-busy", kind: "background", state: "working" },
		]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("held by live session sess-busy");
		expect(readRecords()).toEqual(["sess-busy"]);
		expect(assigned()).toBe(false);
	});

	it("counts a record stamped after liveness was read as live, though the oracle lists its session as stopped (#619)", () => {
		setUp();
		fs.mkdirSync(store.paths.issueClaimsDir(), { recursive: true });
		fs.writeFileSync(
			store.paths.issueClaim(530, "sess-new"),
			JSON.stringify({
				issue: 530,
				sessionId: "sess-new",
				claimedAt: new Date(Date.now() + 60_000).toISOString(),
			}),
		);
		const r = run(ME, [
			ME,
			{ sessionId: "sess-new", kind: "background", state: "stopped" },
		]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("held by live session sess-new");
		expect(assigned()).toBe(false);
	});

	it("counts a record stamped after liveness was read as live, though the oracle did not list it", () => {
		setUp();
		fs.mkdirSync(store.paths.issueClaimsDir(), { recursive: true });
		fs.writeFileSync(
			store.paths.issueClaim(530, "sess-new"),
			JSON.stringify({
				issue: 530,
				sessionId: "sess-new",
				claimedAt: new Date(Date.now() + 60_000).toISOString(),
			}),
		);
		const r = run(ME, [ME]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("held by live session sess-new");
		expect(readRecords()).toEqual(["sess-new"]);
		expect(assigned()).toBe(false);
	});
});

describe("re-claiming", () => {
	it("succeeds for the session already holding it and leaves exactly one record", () => {
		setUp();
		expect(run().status).toBe(0);
		const again = run();
		expect(again.status).toBe(0);
		expect(again.stdout).toContain("Already held by this session");
		expect(readRecords()).toEqual([ME]);
	});
});

describe("inside a headless overflow run (#2608)", () => {
	it("finds itself in the listing the oracle cannot give, and claims", () => {
		setUp();
		const refill = path.join(sb.dir, "refill");
		writeHeadlessRun(refill, "0123abcd", "sess-headless", { cwd: sb.repo });
		const r = runInProcess(SCRIPT, ["530"], {
			env: {
				...envFor("sess-headless", ["sess-other"]),
				WFC_REFILL_DIR: refill,
			},
		});
		expect(r.stderr).not.toContain("session liveness could not be read");
		expect(r.status).toBe(0);
		expect(readRecords()).toEqual(["sess-headless"]);
	});
});

describe("two live sessions racing for one ticket", () => {
	const spawnClaim = (env: NodeJS.ProcessEnv) =>
		new Promise<{ code: number | null; stderr: string }>((resolve) => {
			const child = keptSpawn("concurrent").spawn(
				process.execPath,
				[SCRIPT, "530"],
				{
					env: {
						...env,
						CLAUDE_PROJECT_DIR: sb.repo,
						WFC_CLAIM_HOLD_MS: "500",
					},
					stdio: ["ignore", "ignore", "pipe"],
				},
			);
			let stderr = "";
			child.stderr.on("data", (d) => {
				stderr += d;
			});
			child.on("close", (code) => resolve({ code, stderr }));
		});

	it("never lets both succeed", async () => {
		setUp();
		const live = ["sess-a", "sess-b"];
		for (let round = 0; round < 3; round++) {
			fs.rmSync(store.paths.issueClaimsDir(), { recursive: true, force: true });
			const envs = live.map((s) => envFor(s, live));
			const [a, b] = await Promise.all(envs.map(spawnClaim));
			expect([a.code, b.code].sort()).toEqual([0, 1]);
			const [winner, loser] = a.code === 0 ? ["sess-a", b] : ["sess-b", a];
			expect(loser.stderr).toContain(`held by live session ${winner}`);
			expect(readRecords()).toEqual([winner]);
		}
	}, 30_000);

	it("breaks a mutex left by a process that died holding it, and claims", () => {
		setUp();
		fs.mkdirSync(store.paths.issueClaimsDir(), { recursive: true });
		fs.writeFileSync(
			path.join(store.paths.issueClaimsDir(), ".mutex-530"),
			JSON.stringify({ pid: 999_999, procStart: "1" }),
		);
		const r = run();
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("Recorded the arbiter claim");
		expect(readRecords()).toEqual([ME]);
	});

	it("exits 1 when a live process holds the mutex past the wait, saying to re-run, and writes nothing", () => {
		setUp();
		fs.mkdirSync(store.paths.issueClaimsDir(), { recursive: true });
		fs.writeFileSync(
			path.join(store.paths.issueClaimsDir(), ".mutex-530"),
			JSON.stringify(buildLiveHolder()),
		);
		const r = runInProcess(SCRIPT, ["530"], {
			env: { ...envFor(ME, [ME]), WFC_CLAIM_WAIT_MS: "50" },
		});
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("held the arbiter's lock past its wait");
		expect(r.stderr).toContain("Nothing written — re-run.");
		expect(readRecords()).toEqual([]);
		expect(assigned()).toBe(false);
	});
});

describe("when doubt stands in for an answer", () => {
	it("refuses with exit 1 on an unreadable claim store, naming it, and assigns nothing", () => {
		setUp();
		fs.mkdirSync(path.dirname(store.paths.issueClaimsDir()), {
			recursive: true,
		});
		fs.writeFileSync(store.paths.issueClaimsDir(), "not a directory");
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("issue-claim store");
		expect(r.stderr).toContain("never taken on doubt");
		expect(assigned()).toBe(false);
	});

	it("refuses with exit 1 when session liveness cannot be read, naming it", () => {
		setUp();
		const r = run(ME, null);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("session liveness could not be read");
		expect(readRecords()).toEqual([]);
		expect(assigned()).toBe(false);
	});
});

describe("a ticket that is not an open issue", () => {
	it("refuses a pull request with exit 1 before any write", () => {
		serve("repos/acme/widgets/issues/530", buildIssue({ pull_request: {} }));
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("#530 is a pull request, not an issue.");
		expect(readRecords()).toEqual([]);
		expect(assigned()).toBe(false);
	});

	it("refuses a closed issue with exit 1 before any write", () => {
		serve("repos/acme/widgets/issues/530", buildIssue({ state: "closed" }));
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("#530 is closed");
		expect(readRecords()).toEqual([]);
		expect(readGhCalls(sb)).toEqual(["api repos/acme/widgets/issues/530"]);
		expect(r.stderr).not.toContain("closed watch");
	});

	it("tells a closed watch's judge to judge it unclaimed and reopen before claiming (#5801)", () => {
		serve(
			"repos/acme/widgets/issues/530",
			buildIssue({ state: "closed", labels: [{ name: "watch:closed" }] }),
		);
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			"It is a closed watch: judge its gate unclaimed, and on met reopen it (gh issue reopen 530) before claiming.",
		);
		expect(readRecords()).toEqual([]);
	});
});

describe("what a claim prints", () => {
	it("prints the ticket's title, state, labels and body, then the parent's number, title, labels and body", () => {
		setUp();
		const r = run();
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("#530 claim-issue: claim a ticket");
		expect(r.stdout).toContain("state: open");
		expect(r.stdout).toContain("labels: takes:implement, kind:ticket");
		expect(r.stdout).toContain("Ticket body text.");
		expect(r.stdout).toContain("Parent #528 Spec: claim, file and resolve");
		expect(r.stdout).toContain("labels: kind:spec");
		expect(r.stdout).toContain("Parent body text.");
	});

	it('says "no parent" plainly for a standalone ticket', () => {
		serve(
			"repos/acme/widgets/issues/530",
			buildIssue({ parent_issue_url: null }),
		);
		const r = run();
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("No parent: #530 is standalone.");
	});
});

describe("the comments a claim prints", () => {
	const buildComment = (id: number, body: string, login = `user-${id}`) => ({
		id,
		user: { login },
		body,
		html_url: `https://github.com/acme/widgets/issues/530#issuecomment-${id}`,
		created_at: `2026-12-0${id}T10:00:00Z`,
	});
	const serveComments = (...comments: object[]) =>
		serve("repos/acme/widgets/issues/530/comments", [comments]);

	it("prints them, with no session id too", () => {
		setUp();
		serveComments(buildComment(1, "First."));
		expect(run(null).stdout).toContain(
			"Comment by user-1, 2026-12-01T10:00:00Z — https://github.com/acme/widgets/issues/530#issuecomment-1\n\nFirst.",
		);
	});

	it("still prints the ticket where an owed answer cannot be recorded, warning of it", () => {
		setUp();
		serveComments(
			buildComment(1, "❓ **Q1** — Key shape?\n\n(A) Repo."),
			buildComment(2, "A", "user-1"),
		);
		fs.mkdirSync(owedFile(ME, sb.repo), { recursive: true });
		const r = run();
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("Ticket body text.");
		expect(r.stderr).toContain(
			"#530's comments were not checked for a round answered on GitHub",
		);
	});

	it("still claims where they cannot be read, warning with the command that reads them", () => {
		setUp();
		const r = run();
		expect(r.status).toBe(0);
		expect(readRecords()).toEqual([ME]);
		expect(r.stderr).toContain("#530's comments were not read");
		expect(r.stderr).toContain(
			"`gh issue view 530 --repo acme/widgets --json comments`",
		);
		expect(r.stdout).not.toContain("Comment by");
	});

	it("stays under the Bash cap with every warning, the ticket body and the newest comment whole", () => {
		const body = "b".repeat(3000);
		const newest = "n".repeat(3000);
		serve(
			"repos/acme/widgets/issues/530",
			buildIssue({ body, labels: [{ name: "parked" }] }),
		);
		serve("repos/acme/widgets/issues/528", {
			...parent,
			body: "p".repeat(20_000),
		});
		serveComments(
			buildComment(1, `❓ **Q1** — Key shape?\n\n${"o".repeat(9000)}`),
			buildComment(2, newest, "user-1"),
		);
		fs.writeFileSync(path.join(sb.dir, "unpark-fails"), "");
		const r = run();
		expect(r.status).toBe(0);
		expect((r.stdout + r.stderr).length).toBeLessThanOrEqual(
			BASH_OUTPUT_MAX_CHARS,
		);
		expect(r.stdout).toContain(body);
		expect(r.stdout).toContain(newest);
		expect(r.stdout).toContain("holds a round answered on GitHub");
		expect(r.stderr).toContain("could not remove `parked`");
		expect(r.stdout).toContain("`gh issue view 528 --repo acme/widgets`");
	});
});

describe("from the founder's terminal, with no session id", () => {
	it("assigns the issue and says no arbiter record was written", () => {
		setUp();
		const r = run(null);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("no arbiter record was written");
		expect(readRecords()).toEqual([]);
		expect(assigned()).toBe(true);
	});
});

describe("an assignment failing after the record", () => {
	it("exits 1, saying the record stands and the assignment did not land", () => {
		setUp();
		fs.writeFileSync(path.join(sb.dir, "assign-fails"), "");
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("assigning #530 failed (HTTP 403: no)");
		expect(r.stderr).toContain("re-run to assign");
		expect(readRecords()).toEqual([ME]);
	});
});

describe("the tracker", () => {
	it("is read from .claude/workflow-core.json for every call", () => {
		setUp();
		expect(run().status).toBe(0);
		expect(readGhCalls(sb)).toEqual([
			"api repos/acme/widgets/issues/530",
			"issue edit 530 --repo acme/widgets --add-assignee @me",
			"api repos/acme/widgets/issues/528",
			"api repos/acme/widgets/issues/530/comments --paginate --slurp",
		]);
	});
});

describe("a round answered on GitHub (#7737)", () => {
	const buildComment = (day: number, body: string) => ({
		body,
		html_url: `https://github.com/acme/widgets/issues/530#issuecomment-${day}`,
		created_at: `2026-12-0${day}T10:00:00Z`,
	});
	const Round = "❓ **Q1** — Key shape?\n\n(A) Repo and issue.";

	it("says the answer is owed to the register when a later comment follows the round", () => {
		setUp();
		serve("repos/acme/widgets/issues/530/comments", [
			[buildComment(1, Round), buildComment(2, "A")],
		]);
		const r = run();
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			"#530 holds a round answered on GitHub (https://github.com/acme/widgets/issues/530#issuecomment-1)",
		);
	});

	it("owes nothing for a round no comment follows yet", () => {
		setUp();
		serve("repos/acme/widgets/issues/530/comments", [[buildComment(1, Round)]]);
		expect(run().stdout).not.toContain("answered on GitHub");
	});
});

describe("usage", () => {
	it.each([
		["a malformed", ["abc"], "not an issue number: abc"],
		["a zero", ["0"], "not an issue number: 0"],
		["a missing", [], "missing argument"],
	])(
		"refuses %s issue number with exit 2, naming it, and the usage line",
		(_, args, message) => {
			const r = runInProcess(SCRIPT, args, { env: envFor(ME, [ME]) });
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(message);
			expect(r.stderr).toContain("usage: node scripts/claim-issue.js");
			expect(readGhCalls(sb)).toEqual([]);
		},
	);

	it("refuses a second issue number, naming it and printing usage, rather than claiming the first", () => {
		const r = runInProcess(SCRIPT, ["530", "531"], { env: envFor(ME, [ME]) });
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("unexpected argument: 531");
		expect(r.stderr).toContain("usage:");
		expect(readGhCalls(sb)).toEqual([]);
	});
});

describe("a gh read that does not answer", () => {
	it("exits 1 when the ticket cannot be read, naming gh's reason, and writes nothing", () => {
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("could not read #530 from acme/widgets");
		expect(r.stderr).toContain("HTTP 404");
		expect(readRecords()).toEqual([]);
	});

	it("exits 1 when the parent cannot be read, saying the claim itself stands", () => {
		serve("repos/acme/widgets/issues/530", buildIssue());
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("#530 is claimed, but its parent");
		expect(r.stdout).toContain("Ticket body text.");
		expect(readRecords()).toEqual([ME]);
	});
});

describe("claiming a parked ticket", () => {
	const parked = () =>
		serve(
			"repos/acme/widgets/issues/530",
			buildIssue({ labels: [{ name: "takes:wayfinder" }, { name: "parked" }] }),
		);
	const unparked = () =>
		readGhCalls(sb).some((c) =>
			/^issue edit 530 .*--remove-label parked$/.test(c),
		);

	it("removes the parked label and says so", () => {
		parked();
		serve("repos/acme/widgets/issues/528", parent);
		const r = run();
		expect(r.status).toBe(0);
		expect(unparked()).toBe(true);
		expect(r.stdout).toContain("Removed `parked` from #530.");
	});

	it("leaves an unparked ticket's labels alone", () => {
		setUp();
		expect(run().status).toBe(0);
		expect(unparked()).toBe(false);
	});

	it("still claims where the removal fails, warning with the command", () => {
		parked();
		serve("repos/acme/widgets/issues/528", parent);
		fs.writeFileSync(path.join(sb.dir, "unpark-fails"), "");
		const r = run();
		expect(r.status).toBe(0);
		expect(readRecords()).toEqual([ME]);
		expect(r.stderr).toContain(
			"could not remove `parked` from #530 (HTTP 502: down)",
		);
		expect(r.stderr).toContain("gh issue edit 530 --remove-label parked");
	});
});
