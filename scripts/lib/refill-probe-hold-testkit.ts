import fs from "node:fs";
import path from "node:path";
import { buildFiledLine } from "./filed-line.js";
import { readGhAnswer } from "./gh-fake.ts";
import { buildPrintedAnswer, stubGhRoutes } from "./gh-stub.ts";
import {
	at,
	buildLoopEnv,
	dir,
	polled,
	readLines,
	repo,
	requestStop,
	run,
	scripts,
	settled,
	stub,
	updateControl,
} from "./refill-loop-run-testkit.ts";
import { LOGGED_OUT } from "./repo-hold-fixture.ts";
import { runInProcessAsync } from "./run-in-process.js";

export const HOLD_ISSUE = 77;

export const stateFile = () => at(".refill-loop-state.json");

export const dotGit = (name: string) => path.join(repo, ".git", name);

export const breakHead = () => fs.writeFileSync(dotGit("HEAD"), "junk\n");

export const repairHead = () =>
	fs.writeFileSync(dotGit("HEAD"), "ref: refs/heads/main\n");

export const writeConfig = (root: string) =>
	fs.writeFileSync(
		path.join(root, ".claude", "workflow-core.json"),
		JSON.stringify({ tracker: "o/r" }),
	);

export const serveClose = () => {
	fs.mkdirSync(at("gh-routes"), { recursive: true });
	return stubGhRoutes(
		at("gh-routes"),
		{
			"issue list *": buildPrintedAnswer("[]"),
			[`issue close ${HOLD_ISSUE} *`]: buildPrintedAnswer(""),
			"issue edit *": buildPrintedAnswer(""),
			"*": readGhAnswer(LOGGED_OUT),
		},
		{ log: at("gh-calls") },
	);
};

export const stubFiler = () =>
	stub(
		"file-issue.js",
		`const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(at("filed"))}, JSON.stringify({ args: process.argv.slice(2), body: fs.readFileSync(0, "utf8"), cwd: process.cwd() }) + "\\n");
process.stdout.write(${JSON.stringify(`${buildFiledLine(HOLD_ISSUE, `https://github.com/o/r/issues/${HOLD_ISSUE}`)}\n`)});
`,
	);

export const readFiled = () =>
	readLines(at("filed")).map(
		(l) =>
			JSON.parse(l) as {
				args: string[];
				body: string;
				cwd: string;
			},
	);

export const tickRun = async (
	gh: string,
	over: NodeJS.ProcessEnv = {},
	onTicked: () => Promise<void> = () => Promise.resolve(),
) => {
	fs.rmSync(stateFile(), { force: true });
	return tickOnState(gh, over, onTicked);
};

export const tickOnState = async (
	gh: string,
	over: NodeJS.ProcessEnv = {},
	onTicked: () => Promise<void> = () => Promise.resolve(),
) => {
	updateControl({ stopRequested: false });
	const running = run(1, { ...over, ...(gh ? { WFC_GH: gh } : {}) });
	await polled(
		() =>
			fs.existsSync(stateFile()) &&
			Boolean(JSON.parse(fs.readFileSync(stateFile(), "utf8")).lastTick),
		"no tick wrote its state",
	);
	await onTicked();
	requestStop();
	return settled(running, "run with a probe hold");
};

export const readStatus = async () =>
	(
		await runInProcessAsync(path.join(scripts, "refill-loop.js"), ["status"], {
			cwd: dir,
			env: buildLoopEnv({}),
		})
	).stdout;

export const guardEntry = () => path.join(repo, "scripts", "guard-dispatch.js");

export const hooksFile = () =>
	path.join(repo, "self-plugin", "hooks", "hooks.json");

export const guardRuns = () =>
	readLines(at("guard-runs")).map(
		(l) =>
			JSON.parse(l) as {
				cwd: string;
				dir: string;
				payload: {
					session_id: string;
					tool_name: string;
					tool_input: { file_path: string };
				};
			},
	);
