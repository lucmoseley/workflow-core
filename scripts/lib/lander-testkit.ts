import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, vi } from "vitest";
import { pidAlive } from "./arbiter-proc.js";
import { RECORDED_SHAPES } from "./gh-fake.ts";
import { installGhStubServer } from "./gh-stub.ts";
import { spawnGitSync } from "./git.js";
import { logEnqueue, queueLogFile } from "./queue-log.js";
import { runInProcessAsync } from "./run-in-process.js";
import { shellQuote } from "./sh-quote.mts";
import { waitUntil } from "./wait-for.ts";

const LANDER = path.resolve(__dirname, "../queue-lander.js");
export const OWN_CORE = path.resolve(__dirname, "../..");
const RESOLVE_CORE = "scripts/lib/resolve-core.js";

export let tmp: string;
export let work: string;
export let remote: string;

export const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const commitIn = (dir: string, message: string) => {
	fs.writeFileSync(path.join(dir, `${message}.txt`), message);
	git(dir, "add", "-A");
	git(
		dir,
		"-c",
		"user.email=t@t",
		"-c",
		"user.name=t",
		"commit",
		"-qm",
		message,
	);
	return git(dir, "rev-parse", "HEAD");
};

export const commit = (message: string) => commitIn(work, message);

export const commitAt = (name: string, from: string, write?: () => void) => {
	git(work, "checkout", "-q", "--detach", from);
	write?.();
	return commit(name);
};

// #7522
export const commitWithoutCheckout = (name: string, from: string) => {
	const data = (text: string) => `data ${Buffer.byteLength(text)}\n${text}`;
	const ref = "refs/fixture/commit-without-checkout";
	const r = spawnGitSync(["fast-import", "--quiet", "--date-format=now"], {
		cwd: work,
		encoding: "utf8",
		input: `commit ${ref}\nmark :1\ncommitter t <t@t> now\n${data(`${name}\n`)}from ${from}\nM 100644 inline ${name}.txt\n${data(name)}\nget-mark :1\nreset ${ref}\n\n`,
	});
	if (r.status !== 0)
		throw new Error(
			`git fast-import exited ${r.status}: ${r.error?.message ?? String(r.stderr)}`,
		);
	return String(r.stdout).trim();
};

export const pushQueue = (name: string, from: string, write?: () => void) => {
	const sha = commitAt(name, from, write);
	git(work, "push", "-q", "origin", `${sha}:refs/heads/queue/${name}`);
	return sha;
};

export const logPushOrder = (...refs: [name: string, sha: string][]) => {
	fs.mkdirSync(markers(), { recursive: true });
	const log = queueLogFile(work);
	const at = Date.now();
	for (const [i, [name, sha]] of refs.entries())
		logEnqueue(log, {
			ref: `refs/heads/queue/${name}`,
			sha,
			at: at - 1000 * (refs.length - i),
		});
};

export const useAnchorsMergeDriver = (anchors: string, driver: string) => {
	fs.writeFileSync(
		path.join(work, ".git", "info", "attributes"),
		`${anchors} merge=registry-anchors\n`,
	);
	git(
		work,
		"config",
		"merge.registry-anchors.driver",
		`node ${shellQuote(driver)} %O %A %B`,
	);
};

export const remoteHeads = () =>
	git(remote, "for-each-ref", "--format=%(refname)", "refs/heads/");

export const stubHooks = (names: string[], preCommit = "") => {
	const hooks = path.resolve(
		work,
		git(work, "rev-parse", "--git-common-dir"),
		"hooks",
	);
	const log = path.join(hooks, "calls.log");
	fs.mkdirSync(hooks, { recursive: true });
	for (const hook of names)
		fs.writeFileSync(
			path.join(hooks, hook),
			`#!/bin/sh\necho "${hook} $*" >> '${log}'\n${hook === "pre-commit" ? preCommit : ""}`,
			{ mode: 0o755 },
		);
	return () => fs.readFileSync(log, "utf8").trim().split("\n");
};

export const markers = () => path.join(work, ".claude", "tmp", "markers");

export const levelled = () => path.join(tmp, "levelled");

export const unansweredLog = () => path.join(tmp, "unanswered-gh");

const NO_ARM = "stub tracker has no arm for this gh call";

export const levelStub = () => {
	const stub = path.join(tmp, "level-stub.js");
	if (!fs.existsSync(stub))
		fs.writeFileSync(
			stub,
			`require("node:fs").appendFileSync(${JSON.stringify(levelled())}, process.cwd() + " " + process.argv.slice(2).join(" ") + "\\n");\n`,
		);
	return stub;
};

export const parseLanderPid = (stdout: string) => {
	const pid = /; pid (\d+);/.exec(stdout)?.[1];
	return pid === undefined ? undefined : Number(pid);
};

export const trackLanders = (sandbox: string) => {
	const level = path.join(sandbox, "level-stub.js");
	fs.writeFileSync(level, "");
	vi.stubEnv("WFC_LEVEL_MAIN_SCRIPT", level);
	const pidFile = path.join(sandbox, "work/.claude/tmp/markers/.lander.pid");
	const pids: number[] = [];
	return {
		record: (stdout: string) => {
			const pid = parseLanderPid(stdout);
			if (pid !== undefined) pids.push(pid);
		},
		waitForExit: () =>
			waitUntil(
				`landers ${pids} to exit`,
				() => pids.every((pid) => !pidAlive(pid)) && !fs.existsSync(pidFile),
			),
	};
};

export const seedAdopterTree = (dir: string) => {
	fs.writeFileSync(
		path.join(dir, "CLAUDE.md"),
		"<!-- guard-registry:begin -->\n<!-- guard-registry:end -->\n",
	);
	fs.mkdirSync(path.join(dir, path.dirname(RESOLVE_CORE)), {
		recursive: true,
	});
	fs.copyFileSync(
		path.join(OWN_CORE, RESOLVE_CORE),
		path.join(dir, RESOLVE_CORE),
	);
};

const stubCoreEnv = () => {
	vi.stubEnv("WORKFLOW_CORE_DIR", OWN_CORE);
	vi.stubEnv("WORKFLOW_CORE_CHECKOUT", undefined);
};

export function landerSandbox({
	coreHost = false,
	seedClone,
}: {
	coreHost?: boolean;
	seedClone?: (clone: string) => void;
} = {}): void {
	let template: string;

	beforeAll(() => {
		template = fs.mkdtempSync(path.join(os.tmpdir(), "lander-template-"));
		const bare = path.join(template, "remote.git");
		const clone = path.join(template, "work");
		git(template, "init", "-q", "--bare", "-b", "main", bare);
		git(template, "clone", "-q", bare, clone);
		git(clone, "config", "user.email", "t@t");
		git(clone, "config", "user.name", "t");
		seedAdopterTree(clone);
		if (coreHost) {
			fs.mkdirSync(path.join(clone, ".claude-plugin"));
			fs.writeFileSync(
				path.join(clone, ".claude-plugin", "plugin.json"),
				JSON.stringify({ name: "workflow-core" }),
			);
		}
		commitIn(clone, "seed");
		git(clone, "push", "-q", "origin", "HEAD:main");
		stubCoreEnv();
		seedClone?.(clone);
	});

	beforeEach(() => {
		tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lander-"));
		fs.cpSync(template, tmp, { recursive: true });
		remote = path.join(tmp, "remote.git");
		work = path.join(tmp, "work");
		const config = path.join(work, ".git", "config");
		const was = fs.readFileSync(config, "utf8");
		const url = path.join(template, "remote.git");
		if (!was.includes(url))
			throw new Error(`${config} names no origin at ${url}`);
		fs.writeFileSync(
			config,
			was.replace(url, () => remote),
		);
		stubCoreEnv();
	});

	afterEach(() => {
		try {
			if (fs.existsSync(unansweredLog()))
				throw new Error(
					`${NO_ARM} — add one to TRACKER_HANDLER in scripts/lib/lander-testkit.ts:\n${fs.readFileSync(unansweredLog(), "utf8")}`,
				);
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});
	afterAll(() => fs.rmSync(template, { recursive: true, force: true }));
}

export const asAdopter = () => {
	git(work, "rm", "-rq", ".claude-plugin");
	commit("adopter");
};

export const writeTester = (body: string) => {
	const script = path.join(tmp, "tester.sh");
	fs.writeFileSync(script, `#!/bin/sh\n${body}\n`);
	fs.chmodSync(script, 0o700);
	return script;
};

export const stubTester = (code: number, failing = "") =>
	writeTester(`printf '%s' ${shellQuote(failing)}\nexit ${code}`);

export const stubRedWhile = (name: string, alongside?: string) =>
	writeTester(
		`if git cat-file -e "$1:"${shellQuote(`${name}.txt`)} 2>/dev/null${alongside ? ` && git cat-file -e "$1:"${shellQuote(`${alongside}.txt`)} 2>/dev/null` : ""}; then echo ${shellQuote(`scripts/${name}.test.ts`)}; exit 1; fi\nexit 0`,
	);

export const runLander = (
	tester: string,
	extraEnv: Record<string, string> = {},
) => {
	const env: NodeJS.ProcessEnv = {
		...process.env,
		CLAUDE_PROJECT_DIR: work,
		CLAUDE_CONFIG_DIR: path.join(tmp, "config"),
		WFC_LEVEL_MAIN_SCRIPT: levelStub(),
		...extraEnv,
	};
	delete env.CLAUDE_CODE_SESSION_ID;
	return runInProcessAsync(LANDER, ["run", "--tester", shellQuote(tester)], {
		cwd: work,
		env,
	});
};

export const writeTrackerConfig = () => {
	fs.mkdirSync(path.join(work, ".claude"), { recursive: true });
	fs.writeFileSync(
		path.join(work, ".claude", "workflow-core.json"),
		JSON.stringify({ tracker: "o/here" }),
	);
};

const TRACKER_HANDLER = `const fs = require("node:fs");
const path = require("node:path");
${RECORDED_SHAPES}
const at = (name) => path.join(env.GH_STUB_DIR, name);
const a = argv;
let leaving = false;
const leave = (code) => {
	leaving = true;
	exit(code);
};
const refuse = (why) => {
	fs.appendFileSync(at("unanswered-gh"), JSON.stringify(a) + (why ? " " + why : "") + "\\n");
	err(${JSON.stringify(NO_ARM)} + ": gh " + a.join(" ") + "\\n");
	leave(1);
};
const onlyFlags = (...modelled) => {
	const unread = a.filter((w) => w.startsWith("--") && !["--repo", ...modelled].includes(w));
	if (unread.length > 0) refuse("unmodelled " + unread.join(" "));
};
const read = () => JSON.parse(fs.readFileSync(at("issues.json"), "utf8"));
const write = (all) => fs.writeFileSync(at("issues.json"), JSON.stringify(all));
const flag = (name) => a[a.indexOf(name) + 1];
const is = (...words) => words.every((w, i) => a[i] === w);
const answer = () => {
	if (is("issue", "list")) {
		const state = flag("--state");
		const rows = read().filter((i) => state === "all" || i.state === state.toUpperCase());
		out(asRecorded("issueListRows", rows.map((r) => askedFields(a, r))) + "\\n");
	} else if (is("api") && a[1].endsWith("/labels")) {
		const labels = ["urgent", "bug", "takes:implement", "kind:ticket", "origin:lander-script", "origin:ci-red"].map((name) => ({ name }));
		out(asRecorded("labelsPage", [labels]));
	} else if (is("issue", "create")) {
		if (flag("--title").startsWith("Re-land") && fs.existsSync(at("refuse-reland"))) {
			err("gh down\\n");
			leave(1);
		}
		const all = read();
		const number = 100 + all.length;
		const labels = a.flatMap((w, i) => (w === "--label" ? [{ name: a[i + 1] }] : []));
		all.push({ number, title: flag("--title"), state: "OPEN", labels, body: stdin });
		write(all);
		out(buildCreateAnswer("o/here", number));
	} else if (is("issue", "view")) {
		const row = askedFields(a, read().find((i) => String(i.number) === a[2]));
		const text = asRecorded("issueView", row);
		if (!a.includes("--jq")) out(text + "\\n");
		else {
			const jq = flag("--jq").match(/^\\.(\\w+)$/);
			if (!jq) throw new Error("stub tracker reads no --jq filter but .<field>: " + flag("--jq"));
			// gh's --jq prints a string raw and anything else as JSON.
			const v = row[jq[1]] ?? null;
			out((typeof v === "string" ? v : JSON.stringify(v)) + "\\n");
		}
	} else if (is("issue", "close")) {
		onlyFlags("--comment");
		const all = read();
		const issue = all.find((i) => String(i.number) === a[2]);
		issue.state = "CLOSED";
		issue.closing = flag("--comment");
		write(all);
	} else if (is("issue", "edit")) {
		onlyFlags("--body-file", "--add-label");
		const all = read();
		const issue = all.find((i) => String(i.number) === a[2]);
		if (a.includes("--body-file")) issue.body = fs.readFileSync(path.resolve(cwd, flag("--body-file")), "utf8");
		a.forEach((w, i) => w === "--add-label" && issue.labels.push({ name: a[i + 1] }));
		write(all);
	} else refuse();
};
try {
	answer();
} catch (e) {
	if (leaving) throw e;
	refuse(String(e));
}
`;

export function installStubTracker() {
	const serveGh = installGhStubServer(TRACKER_HANDLER);
	return () => {
		const store = path.join(tmp, "issues.json");
		const refuseReland = path.join(tmp, "refuse-reland");
		fs.writeFileSync(store, "[]");
		const gh = serveGh(tmp);
		writeTrackerConfig();
		const readStore = () => JSON.parse(fs.readFileSync(store, "utf8"));
		return { store, refuseReland, gh, readStore };
	};
}
