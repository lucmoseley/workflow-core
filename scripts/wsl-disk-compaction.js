#!/usr/bin/env node
// #5865

const {
	isTerminalAgent,
	readAgentsForCompaction,
} = require("./lib/agent-liveness.js");
const { caught } = require("./lib/caught.js");
const { now } = require("./lib/check.js");
const { parseOrCode } = require("./lib/cli-args.js");
const { buildFilerSpawn } = require("./lib/file-through.js");
const { findFiledLine } = require("./lib/filed-line.js");
const { ghJson, parseErrLine } = require("./lib/gh.js");
const { objectOrThrow, objectsOrThrow } = require("./lib/json-shape.mts");
const { hostRoot } = require("./lib/host-root.js");
const { originLabel } = require("./lib/issue-origin.js");
const { setLaunchHold } = require("./lib/launch-hold.js");
const { runCommand } = require("./lib/run-command.js");
const { buildScriptFilerArgv } = require("./lib/script-filer-argv.js");
const { scriptPath } = require("./lib/script-path.js");
const { fileDistinctFromSimilar } = require("./lib/similar-titles.js");
const { sleepSync } = require("./lib/sleep-sync.mts");
const { findTrackingIssue } = require("./lib/tracking-issue.js");
const { runCompaction, runSparseWatch } = require("./lib/wsl-disk.js");
const host = require("./lib/wsl-disk-host.js");
const {
	WSL_BUDGET_MS,
	WSL_EXE,
	readInstalled,
} = require("./lib/wsl-version.js");
const { runTask } = require("./lib/windows-host.js");
const { writeFd } = require("./lib/write-fd.js");

const TASK = "WSL Disk Compaction";
const ORIGIN = "disk-watch-script";

const HOLDER = "wsl-disk-compaction";

const WAITING_STATES = new Set(["blocked", "needs_input"]);

// #5044 guess: WSL ships a few releases a month, so 30 reach past any lag the currency check allows
const RELEASES_READ = 30;

const USAGE = `usage: node ${scriptPath("wsl-disk-compaction.js")} run [--now]`;

const wslExe = () => process.env.WFC_WSL_EXE || WSL_EXE;

/**
 * @template T
 * @param {() => T} read
 * @returns {T | {why: string}}
 */
function ghRead(read) {
	try {
		return read();
	} catch (e) {
		return { why: parseErrLine(e) };
	}
}

/**
 * @param {string} title
 * @param {string} body
 * @param {(args: string[]) => import("node:child_process").SpawnSyncReturns<string>} [spawn]
 * @returns {string | {why: string}}
 */
function fileTicket(title, body, spawn = buildFilerSpawn(body, hostRoot())) {
	const ran = fileDistinctFromSimilar(
		buildScriptFilerArgv({
			title,
			labels: ["takes:wayfinder"],
			placement: {
				standalone:
					"the sparse watch of workflow-core#5044, whose ticket is closed",
			},
			origin: ORIGIN,
		}),
		spawn,
	);
	const filed = findFiledLine(ran.stdout ?? "");
	if (filed !== null) return filed.url;
	return {
		why: (
			ran.stderr ||
			ran.error?.message ||
			`file-issue.js exited ${ran.status}`
		).trim(),
	};
}

/** @type {import("./lib/wsl-disk.js").SparsePorts} */
const sparsePorts = {
	readInstalled: () => readInstalled(wslExe(), WSL_BUDGET_MS),
	readIssue: (n) =>
		ghRead(() => {
			const { number, state, state_reason } = objectOrThrow(
				ghJson([
					"api",
					`repos/microsoft/WSL/issues/${n}`,
					"--jq",
					"{number, state, state_reason}",
				]),
				`microsoft/WSL#${n}`,
				{ number: "number", state: "string" },
			);
			return {
				number,
				state,
				state_reason: typeof state_reason === "string" ? state_reason : null,
			};
		}),
	readReleases: () =>
		ghRead(() =>
			objectsOrThrow(
				ghJson([
					"api",
					`repos/microsoft/WSL/releases?per_page=${RELEASES_READ}`,
					"--jq",
					"[.[] | {tag_name, body, prerelease, draft}]",
				]),
				"microsoft/WSL's releases",
				{ tag_name: "string" },
			).map(({ tag_name, body, prerelease, draft }) => ({
				tag_name,
				body: typeof body === "string" ? body : null,
				prerelease: prerelease === true,
				draft: draft === true,
			})),
		),
	findFiled: (title) =>
		ghRead(
			() =>
				findTrackingIssue({ title, label: originLabel(ORIGIN) }, "all")
					?.number ?? null,
		),
	file: fileTicket,
};

/** @returns {{live: number, waiting: number} | {why: string}} */
function readLiveSessions() {
	const listed = readAgentsForCompaction();
	if (listed.why) return { why: listed.why };
	const live = (listed.agents ?? []).filter((a) => !isTerminalAgent(a));
	return {
		live: live.length,
		waiting: live.filter((a) => WAITING_STATES.has(a.state ?? "")).length,
	};
}

/** @type {import("./lib/wsl-disk.js").RunPorts} */
const runPorts = {
	now: () => now(),
	readKernelRelease: host.readKernelRelease,
	readLog: host.readCompactLog,
	appendLine: host.appendCompactLog,
	sparseWatch: () => runSparseWatch(sparsePorts),
	readLiveSessions,
	hold: () => setLaunchHold(HOLDER, "hold"),
	release: () => setLaunchHold(HOLDER, "release"),
	sleep: sleepSync,
	trim: () => runCommand(wslExe(), ["-u", "root", "fstrim", "-av"]),
	startTask: () => runTask(TASK),
	say: (line) => writeFd(2, `${new Date(now()).toISOString()} ${line}\n`),
};

/** @param {string[]} [argv] */
function main(argv = process.argv.slice(2)) {
	const parsed = parseOrCode(argv, {
		usage: USAGE,
		commands: { run: { usage: USAGE, flags: { "--now": "boolean" } } },
	});
	if (typeof parsed === "number") return parsed;
	try {
		return runCompaction(runPorts, { force: parsed.flags["--now"] === true });
	} catch (e) {
		writeFd(2, `wsl-disk-compaction: ${caught(e).message}\n`);
		return 1;
	}
}

if (require.main === module) process.exitCode = main();

module.exports = { fileTicket, main };
