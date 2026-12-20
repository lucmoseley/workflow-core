// @vitest-environment node
// full-sweep-only: #5528
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { buildFiledLine } from "./lib/filed-line.js";
import { readGhAnswer } from "./lib/gh-fake.ts";
import { buildPrintedAnswer, stubGhRoutes } from "./lib/gh-stub.ts";
import {
	at,
	buildLoopEnv,
	dir,
	polled,
	refillSandbox,
	repo,
	requestStop,
	run,
	scripts,
	settled,
	stub,
	updateControl,
} from "./lib/refill-loop-run-testkit.ts";
import { LOGGED_OUT } from "./lib/repo-hold-fixture.ts";
import { runInProcessAsync } from "./lib/run-in-process.js";

refillSandbox();

describe("a repo hold's phone notice on the real tick (#3871)", () => {
	const Issue = 77;
	const stateFile = () => at(".refill-loop-state.json");
	const breakHead = () =>
		fs.writeFileSync(path.join(repo, ".git", "HEAD"), "junk\n");
	const repairHead = () =>
		fs.writeFileSync(path.join(repo, ".git", "HEAD"), "ref: refs/heads/main\n");

	const writeConfig = (isNoticeOn = true) =>
		fs.writeFileSync(
			path.join(repo, ".claude", "workflow-core.json"),
			JSON.stringify({
				tracker: "o/r",
				...(isNoticeOn
					? {
							founderNotice: {
								workflow: "notice.yml",
								repo: "o/r",
								mention: "someone-to-page",
							},
						}
					: {}),
			}),
		);

	const readGhLog = () =>
		fs.existsSync(at("gh-log")) ? fs.readFileSync(at("gh-log"), "utf8") : "";
	const readDispatched = () =>
		[...readGhLog().matchAll(/<!-- (repo-hold-notice [^>]*) -->/g)].map(
			(m) => m[1] ?? "",
		);
	const readPhases = () => readDispatched().map((m) => m.split(" ").at(-1));

	const serve = () => {
		fs.mkdirSync(at("gh-routes"), { recursive: true });
		const comments = readDispatched().map((m) => ({
			body: `@x hello\n\n<!-- ${m} -->`,
		}));
		return stubGhRoutes(
			at("gh-routes"),
			{
				"issue list *": buildPrintedAnswer("[]"),
				[`issue close ${Issue} *`]: buildPrintedAnswer(""),
				"issue edit *": buildPrintedAnswer(""),
				[`issue view ${Issue} *`]: buildPrintedAnswer(
					JSON.stringify({ comments }),
				),
				"run list *": buildPrintedAnswer("[]"),
				"workflow run *": buildPrintedAnswer(""),
				"*": readGhAnswer(LOGGED_OUT),
			},
			{ log: at("gh-log") },
		).gh;
	};

	const tickRun = async (gh: string) => {
		fs.rmSync(stateFile(), { force: true });
		updateControl({ stopRequested: false });
		const running = run(1, { WFC_GH: gh });
		await polled(
			() =>
				fs.existsSync(stateFile()) &&
				Boolean(JSON.parse(fs.readFileSync(stateFile(), "utf8")).lastTick),
			"no tick wrote its state",
		);
		requestStop();
		const done = await settled(running, "run with a hold's notice");
		expect(done.status).toBe(0);
		expect(done.stdout).not.toContain("notice not tended");
		return done;
	};

	const readStatus = async () =>
		(
			await runInProcessAsync(
				path.join(scripts, "refill-loop.js"),
				["status"],
				{ cwd: dir, env: buildLoopEnv({}) },
			)
		).stdout;

	beforeEach(() => {
		writeConfig();
		stub(
			"file-issue.js",
			`process.stdout.write(${JSON.stringify(`${buildFiledLine(Issue, `https://github.com/o/r/issues/${Issue}`)}\n`)});
`,
		);
	});

	it("sends a probe hold one notice on raise and one on clear, with none on the ticks between", async () => {
		breakHead();
		const raised = await tickRun(serve());
		expect(raised.stdout).toContain("raise notice dispatched");
		expect(readGhLog()).toContain("mention=someone-to-page");
		expect(readGhLog()).toContain(`issue=${Issue}`);
		expect(readPhases()).toEqual(["raise"]);
		expect(await readStatus()).toContain("notice: raise dispatched");

		const between = await tickRun(serve());
		expect(between.stdout).toContain("raise notice seen");
		await tickRun(serve());
		expect(readPhases()).toEqual(["raise"]);
		expect(await readStatus()).toContain("notice: raise sent, clear not sent");

		repairHead();
		const cleared = await tickRun(serve());
		expect(cleared.stdout).toContain("repo hold cleared: probe in");
		expect(cleared.stdout).toContain("clear notice dispatched");
		expect(readPhases()).toEqual(["raise", "clear"]);

		const after = await tickRun(serve());
		expect(after.stdout).toContain("clear notice seen");
		await tickRun(serve());
		expect(readPhases()).toEqual(["raise", "clear"]);
	});
});
