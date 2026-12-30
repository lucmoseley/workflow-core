import fs from "node:fs";
import path from "node:path";
import { caught } from "./caught.js";
import { NO_TIMEOUT, spawnOrThrow, spawnRaw } from "./child-spawn.js";
import { monotonicMs } from "./clock.js";
import { readRunReach } from "./code-edges.js";
import { isScript } from "./file-reach.js";
import { dataOrNull, dataOrThrow, readJson, readText } from "./file-read.js";
import { execGit } from "./git.js";
import { asObject } from "./json-shape.mts";
import { parseSteps } from "./migration-note.js";
import { isCoreHost, readPin } from "./plugin-state.js";
import type { Adopters } from "./refill-repos.js";
import { isRunnerFailure, RUN_BUDGETED } from "./run-budgeted.js";
import { shellQuote } from "./sh-quote.mts";
import { COLLECTED_TEST, PY_COLLECTED_TEST } from "./test-kind.mts";
import {
	buildCoverToken,
	type Check,
	type CheckRun,
	compareReds,
	type Red,
	readReds,
} from "./trial-verdict.mts";
import { readConfig } from "./workflow-core-config.js";

// measured: the slowest adopter's test command took 256 s, #8625
const STEP_TIMEOUT_MS = 10 * 60 * 1000; // ruling:R8625-4
// measured: 454 s, 222 s of it queued for the whole-suite slot, #8625
const COMMIT_TIMEOUT_MS = 30 * 60 * 1000; // ruling:R8625-4
// guess: time for a suite runner to end its own children, #8625
const KILL_GRACE_MS = 10 * 1000;
const TRIAL_FILE = "workflow-core-release-trial.md";
const NAMES_RESOLVER =
	/resolve[-_]core\b|resolveCore\b|WORKFLOW_CORE_(?:DIR|CHECKOUT)\b/;
const CALLER_VARS =
	/^(?:CLAUDE|WFC_(?!(?:GH|CLAUDE_BIN)$)|WORKFLOW_CORE_|GIT_|GH_|GITHUB_)/;

interface Core {
	readonly dir: string;
	readonly version: string;
}

interface Copy {
	readonly root: string;
	readonly base: string;
	readonly pin: string;
	readonly installKey: string;
	readonly config: string;
}

interface TrialRequest {
	readonly pluginName: string;
	readonly adopters: Adopters;
	readonly coreRepo: string;
	readonly candidate: Core;
	readonly note: string | null;
	readonly tmp: string;
}

interface TrialReport {
	readonly text: string;
	readonly refusals: readonly string[];
}

const git = (cwd: string, args: string[]): string =>
	execGit(args, {
		cwd,
		env: withoutCallerVars(process.env),
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
		timeout: STEP_TIMEOUT_MS,
	}).trim();

const withoutCallerVars = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
	Object.fromEntries(Object.entries(env).filter(([k]) => !CALLER_VARS.test(k)));

function openCopy(checkout: string, tmp: string, pluginName: string): Copy {
	const root = path.join(tmp, path.basename(checkout));
	git(tmp, [
		"clone",
		"--quiet",
		"--shared",
		"--no-checkout",
		"--no-tags",
		checkout,
		root,
	]);
	const origin = git(checkout, ["remote", "get-url", "origin"]);
	git(root, ["remote", "set-url", "origin", origin]);
	git(root, ["fetch", "--quiet", "--no-tags", "origin", "main"]);
	git(root, ["update-ref", "refs/remotes/origin/main", "FETCH_HEAD"]);
	git(root, ["checkout", "--quiet", "-B", "main", "FETCH_HEAD"]);
	git(root, ["config", "user.name", "workflow-core release trial"]);
	git(root, ["config", "user.email", "release-trial@example.invalid"]);
	if (fs.existsSync(path.join(root, "package-lock.json")))
		spawnOrThrow(
			"npm",
			["ci", "--ignore-scripts", "--prefer-offline", "--no-audit", "--no-fund"],
			{
				cwd: root,
				env: withoutCallerVars(process.env),
				timeout: STEP_TIMEOUT_MS,
			},
		);
	const { pin } = readPin(root, pluginName);
	if (pin === null)
		throw new Error(`.claude/settings.json pins no ${pluginName} release tag`);
	const config = path.join(tmp, `${path.basename(checkout)}-config`);
	fs.mkdirSync(path.join(config, "plugins"), { recursive: true });
	return {
		root,
		config,
		base: git(root, ["rev-parse", "HEAD"]),
		pin: pin.ref,
		installKey: `${pluginName}@${pin.marketplace}`,
	};
}

function pointAt(copy: Copy, core: Core): NodeJS.ProcessEnv {
	fs.writeFileSync(
		path.join(copy.config, "plugins/installed_plugins.json"),
		JSON.stringify({
			version: 2,
			plugins: {
				[copy.installKey]: [
					{
						scope: "project",
						projectPath: copy.root,
						installPath: core.dir,
						version: core.version,
					},
				],
			},
		}),
	);
	return {
		...withoutCallerVars(process.env),
		WORKFLOW_CORE_DIR: core.dir,
		CLAUDE_CONFIG_DIR: copy.config,
		GH_CONFIG_DIR: copy.config,
		GIT_ALLOW_PROTOCOL: "file",
	};
}

function openPin(coreRepo: string, pin: string, tmp: string): Core {
	const dir = path.join(tmp, "pins", pin);
	if (!fs.existsSync(dir)) {
		const tar = path.join(tmp, "pin.tar");
		git(coreRepo, ["archive", "--format=tar", "-o", tar, `refs/tags/${pin}`]);
		fs.mkdirSync(dir, { recursive: true });
		spawnOrThrow("tar", ["-x", "-f", tar, "-C", dir], { timeout: NO_TIMEOUT });
	}
	return { dir, version: pin.replace(/^v/, "") };
}

const readTests = (root: string): string[] =>
	git(root, ["ls-files", "-z"])
		.split("\0")
		.filter((rel) => COLLECTED_TEST.test(rel));

function selectCoreTests(
	root: string,
	tests: readonly string[],
	command: string,
): string[] {
	const runner = new Set(command.split(/\s+/).map((w) => path.normalize(w)));
	const reach = readRunReach(
		root,
		(rel) => runner.has(rel) || COLLECTED_TEST.test(rel),
	);
	const isNaming = (rel: string): boolean =>
		NAMES_RESOLVER.test(dataOrNull(readText(path.join(root, rel))) ?? "");
	return tests.filter((test) =>
		reach(test).files.some(
			(rel) =>
				(rel === test || isScript(path.join(root, rel))) && isNaming(rel),
		),
	);
}

interface Step {
	readonly check: Check;
	readonly ran: string;
	readonly run: (
		env: NodeJS.ProcessEnv,
		only: readonly string[] | null,
	) => Red[];
}

const runShell = (
	command: string,
	cwd: string,
	env: NodeJS.ProcessEnv,
	timeout = STEP_TIMEOUT_MS,
): CheckRun => {
	const r = spawnRaw(
		process.execPath,
		[
			RUN_BUDGETED,
			String(timeout),
			String(KILL_GRACE_MS),
			"/bin/sh",
			"-c",
			command,
		],
		{ cwd, env, timeout: NO_TIMEOUT },
	);
	if (r.error) throw r.error;
	if (isRunnerFailure(r)) throw new Error(r.stderr.trim());
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

const describeTests = (count: number, command: string): string =>
	`${count} core-touching test file(s) (\`${command}\`)`;

const buildFileStep = (
	root: string,
	command: string,
	testFiles: readonly string[],
): Step => {
	const check = {
		id: "commands.test",
		command,
		names: "verdict lines" as const,
		testFiles,
	};
	return {
		check,
		ran: describeTests(testFiles.length, command),
		run: (env, only) => {
			const files = only?.filter((id) => testFiles.includes(id)) ?? [];
			const words = (files.length > 0 ? files : testFiles).map(shellQuote);
			return readReds(
				check,
				runShell(`${command} ${words.join(" ")}`, root, env),
			);
		},
	};
};

const buildCommandStep = (
	root: string,
	check: Check,
	ran = check.id,
): Step => ({
	check,
	ran,
	run: (env) => readReds(check, runShell(check.command, root, env)),
});

function buildTestSteps(root: string): Step[] {
	const { commands, testCanary } = readConfig({ root, quiet: true });
	const command = commands.test;
	const tests = readTests(root);
	const files = selectCoreTests(root, tests, command ?? "");
	if (files.length === 0) return [];
	if (!command)
		throw new Error(
			`${files.length} test file(s) reach the core, and .claude/workflow-core.json declares no commands.test to run them`,
		);
	const takesFileNames = testCanary !== null;
	if (!takesFileNames)
		return [
			buildCommandStep(
				root,
				{
					id: "commands.test",
					command,
					names: "own words",
					testFiles: tests,
				},
				`${describeTests(files.length, command)} in a run of the whole suite`,
			),
		];
	const manifest = dataOrThrow(readJson(path.join(root, "package.json")));
	const scripts = asObject(asObject(manifest)?.scripts);
	const isPytestRun = (rel: string): boolean =>
		scripts?.["test:py"] !== undefined && PY_COLLECTED_TEST.test(rel);
	const pytestFiles = files.filter(isPytestRun);
	const rest = files.filter((rel) => !isPytestRun(rel));
	return [
		...(rest.length > 0 ? [buildFileStep(root, command, rest)] : []),
		...(pytestFiles.length > 0
			? [buildFileStep(root, "npm run test:py --", pytestFiles)]
			: []),
	];
}

function buildCommitStep(root: string): Step {
	const check = {
		id: "commit",
		command: "git commit",
		names: "nothing" as const,
	};
	const tree = path.join(root, ".claude/worktrees/release-trial");
	return {
		check,
		ran: check.id,
		run: (env) => {
			git(root, ["worktree", "add", "--quiet", "--detach", tree, "HEAD"]);
			try {
				if (!fs.existsSync(path.join(tree, ".husky/pre-commit")))
					throw new Error("there is no .husky/pre-commit to commit through");
				fs.writeFileSync(path.join(tree, TRIAL_FILE), "A trial line.\n");
				git(tree, ["add", "--", TRIAL_FILE]);
				return readReds(
					check,
					runShell(
						`git -c core.hooksPath=.husky commit -m "Try a workflow-core release" -- ${TRIAL_FILE}`,
						tree,
						env,
						COMMIT_TIMEOUT_MS,
					),
				);
			} finally {
				git(root, ["worktree", "remove", "--force", tree]);
			}
		},
	};
}

function buildSteps(root: string): Step[] {
	const helper = readConfig({ root, quiet: true }).commands.helper_check;
	return [
		...buildTestSteps(root),
		...(helper
			? [
					buildCommandStep(root, {
						id: "helper_check",
						command: helper,
						names: "nothing",
					}),
				]
			: []),
		buildCommitStep(root),
	];
}

function upgradeCopy(
	copy: Copy,
	candidate: Core,
	env: NodeJS.ProcessEnv,
): string[] {
	const walk = spawnRaw(
		process.execPath,
		[
			path.join(candidate.dir, "scripts/lib/resolve-core.js"),
			"scripts/upgrade.js",
			"--root",
			copy.root,
			"--offline",
		],
		{ cwd: copy.root, env, timeout: STEP_TIMEOUT_MS },
	);
	if (walk.status !== 0) {
		const ended = walk.error?.message ?? `exit ${walk.status ?? walk.signal}`;
		throw new Error(`the upgrade failed (${ended}): ${walk.stderr.trim()}`);
	}
	git(copy.root, ["add", "--all"]);
	git(copy.root, [
		"-c",
		"core.hooksPath=/dev/null",
		"commit",
		"--quiet",
		"--allow-empty",
		"-m",
		`Move to ${candidate.version}`,
	]);
	return walk.stdout.split("\n").filter((l) => l !== "");
}

interface Tried {
	readonly lines: readonly string[];
	readonly refusals: readonly string[];
}

function tryAdopter(
	checkout: string,
	request: TrialRequest,
	covers: string,
): Tried {
	const name = path.basename(checkout);
	const { candidate, tmp, coreRepo, pluginName } = request;
	const copy = openCopy(checkout, tmp, pluginName);
	const env = pointAt(copy, candidate);
	const walked = upgradeCopy(copy, candidate, env);
	const steps = buildSteps(copy.root);
	const first = steps.map((step) => ({ step, reds: step.run(env, null) }));
	const failed = first
		.filter(({ reds }) => reds.length > 0)
		.map(({ step, reds }) => ({
			step,
			reds,
			again: step.run(
				env,
				reds.map((r) => r.id),
			),
		}));
	const held = failed.filter(({ again }) => again.length > 0);
	if (held.length > 0) {
		git(copy.root, ["reset", "--quiet", "--hard", copy.base]);
		git(copy.root, ["clean", "--quiet", "-d", "--force"]);
	}
	const pinEnv =
		held.length > 0 ? pointAt(copy, openPin(coreRepo, copy.pin, tmp)) : env;
	const verdicts = failed.map(({ step, reds, again }) =>
		compareReds(
			reds,
			again,
			again.length > 0
				? step.run(
						pinEnv,
						again.map((r) => r.id),
					)
				: [],
		),
	);
	const broken = verdicts.flatMap((v) => v.broken);
	const isCovered = (r: Red): boolean =>
		covers.includes(buildCoverToken(name, r.id));
	const uncovered = broken.filter((r) => !isCovered(r));
	return {
		lines: [
			...walked,
			`ran ${steps.map((s) => s.ran).join(", ")}`,
			...(steps.some((s) => s.check.names !== "nothing")
				? []
				: ["no test ran: none reaches the core"]),
			...(steps.some((s) => s.check.id === "helper_check")
				? []
				: ["no helper_check ran: the adopter declares none"]),
			...verdicts
				.flatMap((v) => v.cleared)
				.map((id) => `${id} failed once, then passed`),
			...verdicts
				.flatMap((v) => v.standing)
				.map(
					({ id, isComparedByTest }) =>
						`${id} is already red on ${copy.pin}${isComparedByTest ? "" : ", and its output names no single test, so a second failure in it would not show"}`,
				),
			...broken
				.filter(isCovered)
				.map((r) => `${r.id} fails, and an [act] step covers it`),
		],
		refusals:
			uncovered.length === 0
				? []
				: [
						`${name}: ${uncovered.map((r) => r.id).join(", ")} passed on ${copy.pin} and failed on the candidate. Fix the core, or name each in the migration note's [act] step that mends it: ${uncovered.map((r) => buildCoverToken(name, r.id)).join(" ")}\n${[...new Set(uncovered.map((r) => tailOf(r.out)))].join("\n")}`,
					],
	};
}

// guess: a red vitest file's failure block and summary, #8625
const TAIL_LINES = 80;
const tailOf = (out: string): string =>
	out.trimEnd().split("\n").slice(-TAIL_LINES).join("\n");

export function trialAdopters(request: TrialRequest): TrialReport {
	const { adopters: found, note, tmp } = request;
	fs.mkdirSync(tmp, { recursive: true });
	const covers = (note === null ? [] : parseSteps(note))
		.filter((s) => s.type === "act")
		.map((s) => s.text)
		.join("\n");
	const adopters = found.included.filter((root) => !isCoreHost(root)); // ruling:R8625-3
	const refusals: string[] = [];
	const text = found.excluded.map(
		(e) => `adopter trial: left out ${e.root} (${e.why})\n`,
	);
	if (adopters.length === 0)
		text.push("adopter trial: none, since no adopter checkout was found\n");
	for (const checkout of adopters) {
		const name = path.basename(checkout);
		const from = monotonicMs();
		try {
			const tried = tryAdopter(checkout, request, covers);
			refusals.push(...tried.refusals);
			const took = Math.round((monotonicMs() - from) / 1000);
			text.push(
				`adopter trial: ${name}, ${took} s\n`,
				...tried.lines.map((l) => `  ${l}\n`),
			);
		} catch (err) {
			refusals.push(`${name}: the trial could not run: ${caught(err).message}`);
		} finally {
			for (const dir of [name, `${name}-config`])
				fs.rmSync(path.join(tmp, dir), { recursive: true, force: true });
		}
	}
	return { text: text.join(""), refusals };
}
