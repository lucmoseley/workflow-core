const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { readCurrentBootId, readProcStartOf } = require("./arbiter-proc.js");
const { writeFileAtomic } = require("./atomic-write.js");
const {
	OVERFLOW_PREFIX,
	OVERFLOW_SESSION_VAR,
	overflowEffort,
	overflowModel,
} = require("./model-table.js");
const { readBuildArgs, routedBuildArgs } = require("./build-launch.mts");
const { isBurnOn } = require("./burn-mode.js");
const { caught } = require("./caught.js");
const {
	flagValue,
	parseOrCode,
	printExit,
	usageRefusal,
} = require("./cli-args.js");
const { claudeBin } = require("./claude-bin.js");
const { withoutTestClocks } = require("./clock.js");
const {
	readEndResult,
	freshRunDir,
	readLiveAgents,
	readRun,
	stop,
} = require("./headless-runs.js");
const { forgetRoots } = require("./inherited-roots.js");
const { launchAuthRefusal } = require("./launch-auth.js");
const { withDesignPlugin } = require("./launch-labels.mts");
const { buildOverflowLaunch, OVERFLOW_KEY_VAR } = require("./overflow-key.js");
const { transcriptPath } = require("./project-slug.js");
const { findOverflowSeat, readDeclaredSeats } = require("./refill-seats.js");
const { scriptPath } = require("./script-path.js");
const { settingsLockout } = require("./settings-lockout.js");
const { writeFd } = require("./write-fd.js");

const CONTRACT = path.join(__dirname, "headless-contract.md");

/** @param {string} name */
const buildOverflowName = (name) =>
	name.startsWith(OVERFLOW_PREFIX) ? name : `${OVERFLOW_PREFIX}${name}`;

/** @typedef {import("./headless-runs.js").RunRecord} RunRecord */

/**
 * @param {{seat: string, cwd: string, prompt: string, resume?: string,
 *   copyDraft: boolean}} run
 * @returns {string[]}
 */
function readModelArgs({ seat, cwd, prompt, resume, copyDraft }) {
	const build =
		resume === undefined
			? routedBuildArgs(prompt, isBurnOn(), copyDraft)
			: readBuildArgs(transcriptPath(seat, cwd, resume));
	return build.length > 0
		? build
		: ["--model", overflowModel(), "--effort", overflowEffort()];
}

/**
 * @param {{keyVar: string, cwd: string, budgetUsd?: number, prompt: string,
 *   resume?: string, name?: string, founderReply?: boolean, design?: boolean, copyDraft?: boolean}} opts
 * @returns {{record: RunRecord}|{why: string}}
 */
function launch({
	keyVar,
	cwd,
	budgetUsd,
	prompt,
	resume,
	name,
	founderReply,
	design,
	copyDraft = false,
}) {
	if (resume !== undefined) {
		const lockout = settingsLockout(cwd);
		if (lockout) return { why: lockout };
	}
	const list = readDeclaredSeats();
	if (list.errors.length > 0) return { why: list.errors.join("\n") };
	const seat = findOverflowSeat(list, keyVar);
	if (!seat)
		return { why: `${keyVar} is not an overflow seat's key in the seat file` };
	const built = buildOverflowLaunch(seat.keyVar, {
		...withoutTestClocks(process.env),
		CLAUDE_CONFIG_DIR: seat.dir,
	});
	if ("why" in built) return built;
	const { settings, env } = built;
	forgetRoots(env);
	const bin = claudeBin(env);
	const refusal = launchAuthRefusal({ bin, env, cwd, settings, bg: false });
	if (refusal) return { why: refusal };

	/** @type {string[]} */
	let modelArgs;
	try {
		modelArgs = readModelArgs({
			seat: seat.dir,
			cwd,
			prompt,
			resume,
			copyDraft,
		});
	} catch (e) {
		return { why: caught(e).message };
	}

	const { jobId, dir } = freshRunDir();
	const jobDir = path.join(dir, "job");
	fs.mkdirSync(path.join(jobDir, "tmp"), { recursive: true });
	env.CLAUDE_JOB_DIR = jobDir;
	const log = path.join(dir, "out.jsonl");
	const stderr = path.join(dir, "stderr.log");
	const sessionId = resume ?? crypto.randomUUID();
	env.WFC_NAME_PREFIX = OVERFLOW_PREFIX;
	env.WFC_NAME_PREFIX_SESSION = sessionId;
	env[OVERFLOW_SESSION_VAR] = sessionId;
	env[OVERFLOW_KEY_VAR] = seat.keyVar;

	const out = fs.openSync(log, "a");
	const err = fs.openSync(stderr, "a");
	const child = spawn(
		bin,
		[
			"-p", // ruling:R7738-788
			resume ? "--resume" : "--session-id",
			sessionId,
			"--output-format",
			"stream-json",
			"--verbose",
			...modelArgs,
			...(budgetUsd === undefined
				? []
				: ["--max-budget-usd", String(budgetUsd)]),
			"--settings",
			design ? withDesignPlugin(settings) : settings,
			...(name === undefined ? [] : ["-n", buildOverflowName(name)]),
			"--append-system-prompt",
			fs.readFileSync(CONTRACT, "utf8"),
			// workflow-core#4671
			"--",
			prompt,
		],
		{ cwd, env, detached: true, stdio: ["ignore", out, err] },
	);
	fs.closeSync(out);
	fs.closeSync(err);
	const pid = child.pid;
	if (pid === undefined) {
		fs.rmSync(dir, { recursive: true, force: true });
		return { why: `could not spawn ${bin}` };
	}
	child.unref();

	/** @type {RunRecord} */
	const record = {
		jobId,
		sessionId,
		pid,
		procStart: readProcStartOf(pid),
		bootId: readCurrentBootId(),
		pgid: pid,
		seat: seat.dir,
		keyVar: seat.keyVar,
		cwd,
		prompt,
		log,
		stderr,
		launchedAt: Date.now(),
		...(founderReply ? { founderReply: true } : {}),
	};
	writeFileAtomic(path.join(dir, "run.json"), `${JSON.stringify(record)}\n`);
	return { record };
}

module.exports = { launch, main };

const LAUNCH_USAGE = `usage: node ${scriptPath("lib/headless-sessions.js")} launch --key <key var> --cwd <dir> --budget <usd> [--name <name>] [--resume <session id>] [--design] [--copy-draft] [--] <prompt>`;
const USAGE = `${LAUNCH_USAGE}\n       … list | stop <job id> | result <job id>`;

/** @type {import("./cli-args.js").CliSpec} */
const CLI = {
	usage: USAGE,
	commands: {
		launch: {
			usage: LAUNCH_USAGE,
			flags: {
				"--key": "value",
				"--cwd": "value",
				"--budget": "value",
				"--name": "value",
				"--resume": "value",
				"--design": "boolean",
				"--copy-draft": "boolean",
			},
			min: 1,
		},
		list: { usage: USAGE },
		stop: { usage: USAGE, min: 1 },
		result: { usage: USAGE, min: 1 },
	},
};

/** @param {import("./cli-args.js").Parsed} parsed */
function launchCommand({ flags, positionals }) {
	const key = flagValue(flags, "--key");
	const cwd = flagValue(flags, "--cwd");
	const name = flagValue(flags, "--name");
	const resume = flagValue(flags, "--resume");
	const design = flags["--design"] === true;
	const copyDraft = flags["--copy-draft"] === true;
	const [prompt] = positionals;
	const budgetUsd = Number(flagValue(flags, "--budget"));
	if (!key || !cwd || !(budgetUsd > 0) || !prompt)
		return printExit(
			usageRefusal(
				LAUNCH_USAGE,
				"launch needs --key, --cwd, a --budget above 0 and a prompt",
			),
		);
	const launched = launch({
		keyVar: key,
		cwd: path.resolve(cwd),
		budgetUsd,
		prompt,
		...(name === undefined ? {} : { name }),
		...(resume === undefined ? {} : { resume }),
		...(design ? { design } : {}),
		...(copyDraft ? { copyDraft } : {}),
	});
	if ("why" in launched) {
		writeFd(2, `REFUSED: ${launched.why}\n`);
		return 1;
	}
	const { jobId, sessionId } = launched.record;
	writeFd(1, `${jobId}\nsession ${sessionId}\n`);
	return 0;
}

/** @param {string} jobId */
function resultCommand(jobId) {
	const run = readRun(jobId);
	if (!run) {
		writeFd(2, `no headless run ${jobId}\n`);
		return 1;
	}
	writeFd(1, `${JSON.stringify(readEndResult(run))}\n`);
	return 0;
}

/** @param {string[]} argv */
async function main(argv) {
	const parsed = parseOrCode(argv, CLI);
	if (typeof parsed === "number") return parsed;
	const [a = ""] = parsed.positionals;
	if (parsed.command === "launch") return launchCommand(parsed);
	if (parsed.command === "list") {
		writeFd(1, `${JSON.stringify(readLiveAgents())}\n`);
		return 0;
	}
	if (parsed.command === "stop") {
		writeFd(1, `${stop(a)}\n`);
		return 0;
	}
	return resultCommand(a);
}

if (require.main === module)
	main(process.argv.slice(2)).then(
		(code) => {
			process.exitCode = code;
		},
		(err) => {
			writeFd(2, `${caught(err).message}\n`);
			process.exitCode = 1;
		},
	);
