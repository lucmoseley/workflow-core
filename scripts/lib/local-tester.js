const { spawn } = require("node:child_process");
const { execGit, gitBinary, gitSpawnOptions } = require("./git.js");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { noop } = require("./noop.js");
const { readPsRows, readTreePssKb, sampleTreePeak } = require("./admission.js");
const { caught } = require("./caught.js");
const { spawnOrThrow } = require("./child-spawn.js");
const { readLoad1 } = require("./cpu-sample.js");
const { dataOrThrow, readBytes, readText } = require("./file-read.js");
const {
	ROUTE_DOC,
	describeUnread,
	hasPythonTest,
	parseRouteRows,
} = require("./python-routes.js");
const { MARKERS_REL, markersDir } = require("./marker-root.js");
const { appendRetained } = require("./retained-jsonl.js");
const {
	RUN_RECORD_RETAIN_MS,
	localSeconds,
	meanLoad,
	readWholePeak,
	runRecordFile,
	recordRun,
} = require("./lander-run-record.js");
const { writeFd } = require("./write-fd.js");
const { CEILING_LINE } = require("./suite-ceiling.js");
const {
	noVerdictWhy,
	parseFailingRun,
	parseFailingTests,
	parsePlainLines,
} = require("./suite-output.js");
const {
	chargeMb: launchChargeMb,
	isWholeLanderRun,
} = require("./launch-charge.js");
const { readLiveCharged } = require("./suite-queue.js");
const { queueExitLogPath } = require("./queue-exit-log.js");
const { LANDER_ROLE, suiteSlot } = require("./suite-slot.js");
const { LANDER_WORKTREE } = require("./worktree-dirs.js");
const { readConfig, wholeRunShardCount } = require("./workflow-core-config.js");
const { latestTimings } = require("./latest-timings.js");
const { LANDER_RUN } = require("./session-id.js");
const { voidProof } = require("./verdict-probe.js");
const { npmBin } = require("./npm-bin.js");
const { INSTALL_TIMEOUT_MS, LOCKFILE } = require("./npm-ci-staging.js");

/** @param {NodeJS.ProcessEnv} [base] */
const rootlessEnv = (base = process.env) => {
	const env = { ...base };
	delete env.CLAUDE_PROJECT_DIR;
	delete env.CLAUDE_PLUGIN_ROOT;
	delete env.WFC_REPO_ROOT;
	delete env.WFC_DISPATCH_ROOT;
	return env;
};

/** @typedef {import("./queue-lander.js").Verdict} Verdict */
/** @typedef {import("./queue-lander.js").QueueTester} QueueTester */

// guess, workflow-core#2403
const CHECKOUT_TIMEOUT_MS = 120 * 1000;
const HOLDER_RECORD = ".lander-memory-holders.jsonl";
// guess, workflow-core#3764
const HOLDERS_KEPT = 10;
// guess, workflow-core#3764
const HOLDER_COMMAND_CHARS = 120;
const STAMP = path.join("node_modules", ".lander-lock-hash");

/**
 * @typedef {import("./suite-slot.js").Admission} Admission
 * @typedef {{peakKb: number, samples: number, loads: number[]}} TreeSample
 * @typedef {{code: number|null, signal: string|null, out: string,
 *   error: string|null} & TreeSample} RunResult
 * @typedef {{command: string, args: string[], label?: string,
 *   env?: Record<string, string>}} Run
 * @typedef {(bin: string, args: string[], cwd: string,
 *   opts: {timeout?: number, maxBuffer?: number,
 *   env?: NodeJS.ProcessEnv}) => void} Exec
 * @typedef {object} LocalTesterOptions
 * @property {string} root
 * @property {(slot: {chargeMb: number, named: boolean, queueLog: string|null, place: import("./suite-slot.js").QueuePlace|undefined}) => Promise<Admission>} [admit]
 * @property {Exec} [exec]
 * @property {string} [pytest]
 * @property {(pid: number) => number} [treePss]
 * @property {(dir: string) => string|null} [timings]
 * @property {() => void} [beat]
 */

/**
 * @param {string} out
 * @returns {string|null}
 */
function parseCeilingKillReason(out) {
	const line = parsePlainLines(out).find((l) => l.startsWith(CEILING_LINE));
	return line === undefined ? null : `killed: ${line}`;
}

/**
 * @param {{queueDir?: string}} [options]
 * @returns {import("./admission.js").Landers}
 */
function readLiveLanders({ queueDir } = {}) {
	const { records, unread } = readLiveCharged(
		LANDER_ROLE,
		launchChargeMb({ kind: "lander", files: [] }),
		queueDir,
	);
	return {
		live: records.map(({ pid, chargeMb }) => ({ pid, chargeMb })),
		unread,
	};
}

/**
 * @param {Run} run
 * @param {string} cwd
 * @param {() => void} onSpawn
 * @param {(pid: number) => number} treePss
 * @returns {Promise<RunResult>}
 */
const shellRun = ({ command, args, env }, cwd, onSpawn, treePss) =>
	new Promise((resolve) => {
		const child = spawn("sh", ["-c", `${command} "$@"`, "tester", ...args], {
			cwd,
			env: { ...rootlessEnv(), ...env, [LANDER_RUN]: "1" },
			stdio: ["ignore", "pipe", "pipe"],
		});
		let out = "";
		/** @param {Buffer} chunk */
		const keep = (chunk) => {
			out += chunk;
			process.stderr.write(chunk);
		};
		/** @type {ReturnType<typeof sampleTreePeak> | undefined} */
		let sampler;
		/** @type {number[]} */
		const loads = [];
		/** @param {number} pid */
		const noteLoadAndReadPss = (pid) => {
			const load = readLoad1();
			if (load !== null) loads.push(load);
			return treePss(pid);
		};
		const stop = () => ({
			...(sampler?.stop() ?? { peakKb: 0, samples: 0 }),
			loads,
		});
		child.stdout.on("data", keep);
		child.stderr.on("data", keep);
		child.on("spawn", () => {
			sampler = sampleTreePeak(child.pid, { treePss: noteLoadAndReadPss });
			onSpawn();
		});
		child.on("error", (err) => {
			resolve({
				code: null,
				signal: null,
				out,
				error: err.message,
				...stop(),
			});
		});
		child.on("close", (code, signal) => {
			resolve({ code, signal, out, error: null, ...stop() });
		});
	});

/** @type {Exec} */
const execOrThrow = (bin, args, cwd, opts) => {
	spawnOrThrow(bin, args, {
		timeout: CHECKOUT_TIMEOUT_MS,
		...opts,
		cwd,
		env: rootlessEnv(opts?.env),
		stdio: ["ignore", "pipe", "pipe"],
	});
};

/**
 * @param {unknown} err
 */
function whyFailed(err) {
	const e = caught(err);
	const last = (e.stderr ?? "").trim().split("\n").pop();
	return last || e.message;
}

/**
 * @param {string} root
 * @param {string} dir
 * @param {string} sha
 * @param {Exec} exec
 */
function checkOut(root, dir, sha, exec) {
	if (!fs.existsSync(path.join(dir, ".git"))) {
		fs.rmSync(dir, { recursive: true, force: true });
		runGit(exec, root, ["worktree", "prune"]);
		fs.mkdirSync(path.dirname(dir), { recursive: true });
		runGit(exec, root, ["worktree", "add", "--detach", dir, sha]);
		return;
	}
	runGit(exec, dir, ["checkout", "--quiet", "--detach", "--force", sha]);
	runGit(exec, dir, ["clean", "-ffdq"]);
}

/**
 * @param {Exec} exec
 * @param {string} cwd
 * @param {string[]} args
 */
const runGit = (exec, cwd, args) =>
	exec(gitBinary(), args, cwd, gitSpawnOptions({ cwd }, args));

/**
 * @param {string} dir
 * @returns {string[]}
 */
function readTrackedLockDirs(dir) {
	return execGit(["ls-files", "-z", "--", `*${LOCKFILE}`], {
		cwd: dir,
		env: rootlessEnv(),
		timeout: CHECKOUT_TIMEOUT_MS,
		encoding: "utf8",
	})
		.split("\0")
		.filter((f) => path.posix.basename(f) === LOCKFILE)
		.map((f) => path.posix.dirname(f))
		.sort();
}

/**
 * @param {string} dir
 * @param {Exec} exec
 * @param {() => void} beat
 */
function install(dir, exec, beat) {
	for (const rel of readTrackedLockDirs(dir)) {
		const at = path.join(dir, rel);
		const lock = readBytes(path.join(at, LOCKFILE));
		if (lock.state === "absent") continue;
		if (lock.state === "unreadable") throw lock.error;
		const hash = crypto.createHash("sha256").update(lock.data).digest("hex");
		const stamp = path.join(at, STAMP);
		const stamped = readText(stamp);
		if (stamped.state === "read" && stamped.data.trim() === hash) continue;
		const scripts = rel === "." ? [] : ["--ignore-scripts"];
		beat();
		exec(npmBin(), ["ci", ...scripts, "--no-audit", "--no-fund"], at, {
			timeout: INSTALL_TIMEOUT_MS,
		});
		fs.mkdirSync(path.dirname(stamp), { recursive: true });
		fs.writeFileSync(stamp, `${hash}\n`);
	}
}

/**
 * @param {string[]} files
 * @param {string|null} test
 * @param {Run|false} python
 * @returns {Run[] | string}
 */
function rerunsOf(files, test, python) {
	const py = python ? files.filter((f) => f.endsWith(".py")) : [];
	const rest = files.filter((f) => !py.includes(f));
	if (rest.length > 0 && !test) return "no test command is declared";
	return [
		...(test && rest.length > 0 ? [{ command: test, args: rest }] : []),
		...(python && py.length > 0
			? [{ ...python, args: [...python.args, ...py] }]
			: []),
	];
}

/**
 * @param {string} dir
 * @returns {{ routesPython: boolean } | string}
 */
function readPythonRouting(dir) {
	const { rows, unread } = parseRouteRows(
		dataOrThrow(readText(path.join(dir, ROUTE_DOC))) ?? "",
	);
	if (unread.length > 0) return describeUnread(unread);
	if (!rows.some((r) => r.kind === "test")) return { routesPython: false };
	const tracked = execGit(["ls-files", "-z", "--", "*.py"], {
		cwd: dir,
		encoding: "utf8",
	})
		.toString()
		.split("\0")
		.filter(Boolean);
	return { routesPython: hasPythonTest(rows, tracked) };
}

/**
 * @param {string} dir
 * @param {string} pytest
 * @param {string[]} files
 * @param {(dir: string) => string|null} timings
 * @returns {Run[][] | string}
 */
function readRunsAt(dir, pytest, files, timings) {
	let config;
	let routing;
	try {
		config = readConfig({ root: dir, quiet: true });
		routing = readPythonRouting(dir);
	} catch (err) {
		return `the config or route table at the sha will not read: ${caught(err).message}`;
	}
	if (typeof routing === "string") return routing;
	const { routesPython } = routing;
	const { test, full_test } = config.commands;
	/** @type {Run} */
	const python = {
		command: "node",
		args: [pytest],
		label: `node ${path.basename(pytest)}`,
	};
	if (files.length > 0) {
		const present = files.filter((f) => fs.existsSync(path.join(dir, f)));
		if (present.length === 0) return [];
		const runs = rerunsOf(present, test, routesPython && python);
		return typeof runs === "string" ? runs : [runs];
	}
	/** @type {Run} */
	const wholePython = {
		...python,
		args: [pytest, "--full"],
		label: `${python.label} --full`,
	};
	const whole = full_test ?? test;
	if (!whole) return routesPython ? [[wholePython]] : [];
	const shards = wholeRunShardCount(config);
	const packedBy = shards > 1 ? timings(dir) : null;
	const env = packedBy === null ? {} : { env: { WFC_SHARD_TIMINGS: packedBy } };
	return Array.from({ length: shards }, (_, i) => {
		const shard = `--shard=${i + 1}/${shards}`;
		return [
			shards > 1
				? { command: whole, args: [shard], label: `${whole} ${shard}`, ...env }
				: { command: whole, args: [] },
			...(routesPython && i === shards - 1 ? [wholePython] : []),
		];
	});
}

/**
 * @typedef {{root: string, dir: string, sha: string, exec: Exec}} Checkout
 */

/**
 * @typedef {object} SlotRuns
 * @property {() => Promise<Admission>} admit
 * @property {(pid: number) => number} treePss
 * @property {{ran: number} & TreeSample} tally
 * @property {() => void} beat
 */

/**
 * @param {Checkout} checkout
 * @returns {string|null}
 */
function checkOutOrWhy({ root, dir, sha, exec }) {
	try {
		checkOut(root, dir, sha, exec);
		return null;
	} catch (err) {
		return `checkout failed: ${whyFailed(err)}`;
	}
}

/**
 * @param {Checkout} checkout
 * @param {() => void} beat
 * @returns {string|null}
 */
function checkOutAndInstall(checkout, beat) {
	const why = checkOutOrWhy(checkout);
	if (why !== null) return why;
	beat();
	try {
		install(checkout.dir, checkout.exec, beat);
		return null;
	} catch (err) {
		return `install failed: ${whyFailed(err)}`;
	}
}

/**
 * @param {Run[][]} groups
 * @param {Checkout} checkout
 * @param {SlotRuns} slotRuns
 * @returns {Promise<Verdict>}
 */
async function runEach(groups, checkout, { admit, treePss, tally, beat }) {
	/** @type {Set<string>} */
	const failing = new Set();
	/** @type {import("./queue-lander.js").Failure[]} */
	const failures = [];
	for (const runs of groups) {
		/** @type {Admission} */
		let slot;
		try {
			slot = await admit();
		} catch (err) {
			return {
				kind: "unknown",
				reason: `no suite slot: ${caught(err).message}`,
			};
		}
		if (!slot.ok)
			return { kind: "unknown", reason: slot.reason, transient: true };
		try {
			const unready = checkOutAndInstall(checkout, beat);
			if (unready !== null) return { kind: "unknown", reason: unready };
			const why = await runInSlot(runs, checkout.dir, {
				spawned: slot.spawned,
				treePss,
				tally,
				failing,
				failures,
				root: checkout.root,
			});
			if (why !== null)
				return {
					kind: "unknown",
					reason:
						failing.size > 0
							? `${why}, after ${[...failing].join(", ")} failed`
							: why,
				};
		} finally {
			slot.release();
		}
	}
	if (failing.size === 0) return { kind: "green" };
	return {
		kind: "red",
		files: [...failing],
		...(failures.length > 0 ? { failures } : {}),
	};
}

/**
 * @param {string} command
 * @param {{ code: number | null, out: string }} r
 * @param {string} root
 * @param {string | null} shortWhy
 */
function voidProofOnNamelessRed(command, r, root, shortWhy) {
	const ceiling = parseCeilingKillReason(r.out);
	if (ceiling !== null) return `${command} exited ${r.code} ${ceiling}`;
	const namingWhy = shortWhy ?? "naming no failing file in the tree";
	if (voidProof(`${command} exited ${r.code}`, path.join(root, MARKERS_REL)))
		writeFd(
			2,
			`local-tester: ${command} went red ${namingWhy}, so its verdict proof is marked failed and commits run the suite again.\n`,
		);
	return `${command} exited ${r.code} ${namingWhy}`;
}

/**
 * @param {Run[]} runs
 * @param {string} dir
 * @param {{spawned: () => void, treePss: (pid: number) => number,
 *   tally: SlotRuns["tally"], failing: Set<string>,
 *   failures: import("./queue-lander.js").Failure[], root: string}} into
 * @returns {Promise<string|null>}
 */
async function runInSlot(
	runs,
	dir,
	{ spawned, treePss, tally, failing, failures, root },
) {
	for (const run of runs) {
		const r = await shellRun(run, dir, spawned, treePss);
		tally.peakKb = Math.max(tally.peakKb, r.peakKb);
		tally.samples += r.samples;
		tally.loads.push(...r.loads);
		const command = run.label ?? run.command;
		if (r.error !== null) return `${command} did not start: ${r.error}`;
		tally.ran += 1;
		if (r.code === null)
			return `${command} was killed by ${r.signal ?? "an unknown signal"}`;
		if (r.code === 0) continue;
		const noVerdict = noVerdictWhy(r.code);
		if (noVerdict !== null) return `${command} ${noVerdict}`;
		const parsed = parseFailingRun(r.out);
		const files = parsed.files.filter((f) => fs.existsSync(path.join(dir, f)));
		if (files.length === 0)
			return voidProofOnNamelessRed(command, r, root, parsed.why);
		for (const f of files) failing.add(f);
		failures.push(
			...parseFailingTests(r.out).filter((t) => files.includes(t.file)),
		);
	}
	return null;
}

/**
 * @param {string} root
 * @param {string} sha
 * @param {import("./admission.js").PsRead} ps
 */
function recordHolders(root, sha, ps) {
	if (!ps.ok) {
		writeFd(2, `lander: memory holders unread: ${ps.error}\n`);
		return;
	}
	const holders = [...ps.rows]
		.sort((a, b) => b.rssKb - a.rssKb)
		.slice(0, HOLDERS_KEPT)
		.map((r) => ({
			pid: r.pid,
			rssMb: Math.floor(r.rssKb / 1024),
			command: r.args.slice(0, HOLDER_COMMAND_CHARS),
		}));
	const file = path.join(markersDir(root), HOLDER_RECORD);
	const line = { at: new Date().toISOString(), sha, holders };
	if (!appendRetained(file, line, RUN_RECORD_RETAIN_MS))
		writeFd(2, `lander: memory holders unwritten: ${file}\n`);
}

/**
 * @param {Checkout} checkout
 * @param {string} pytest
 * @param {string[]} files
 * @param {(dir: string) => string|null} timings
 * @returns {Run[][] | string}
 */
function checkedOutRuns(checkout, pytest, files, timings) {
	return (
		checkOutOrWhy(checkout) ?? readRunsAt(checkout.dir, pytest, files, timings)
	);
}

/**
 * @param {string} dir
 * @returns {string|null}
 */
function readLatestTimings(dir) {
	const { file, failed } = latestTimings(dir);
	if (failed !== null)
		writeFd(
			2,
			`lander: shard timings not refreshed (${failed}) — ${file ?? "splitting by file count"}\n`,
		);
	return file;
}

/**
 * @param {() => Promise<Admission>} admit
 * @returns {{admit: () => Promise<Admission>, shut: string|null}}
 */
function watchMemoryShut(admit) {
	/** @type {{admit: () => Promise<Admission>, shut: string|null}} */
	const watched = {
		shut: null,
		admit: async () => {
			const slot = await admit();
			if (!slot.ok && slot.memoryShut) watched.shut = slot.reason;
			return slot;
		},
	};
	return watched;
}

/**
 * @param {string} root
 * @param {readonly string[]} files
 * @returns {number}
 */
function landerChargeMb(root, files) {
	if (!isWholeLanderRun(files))
		return launchChargeMb({ kind: "lander", files });
	const whole = launchChargeMb({ kind: "lander", files: [] });
	const measured = readWholePeak(runRecordFile(root));
	if ("peakMb" in measured)
		return launchChargeMb({ kind: "lander", files, wholeMb: measured.peakMb });
	writeFd(
		2,
		`lander: charged ${whole} MB, not this repo's peak: ${measured.why}\n`,
	);
	return whole;
}

/**
 * @param {LocalTesterOptions} options
 * @returns {QueueTester}
 */
function localTester({
	root,
	admit = suiteSlot,
	exec = execOrThrow,
	pytest = path.join(__dirname, "..", "run-pytest.js"),
	treePss = readTreePssKb,
	timings = readLatestTimings,
	beat = noop,
}) {
	const dir = path.join(root, LANDER_WORKTREE);
	const queueLog = queueExitLogPath(root);
	/** @type {{ask: string, place: import("./suite-slot.js").QueuePlace} | null} */
	let refused = null;
	return {
		repeatsSuite: true,
		async verdict(_place, sha, files = []) {
			/** @type {Checkout} */
			const checkout = { root, dir, sha, exec };
			const groups = checkedOutRuns(checkout, pytest, files, timings);
			if (typeof groups === "string")
				return { kind: "unknown", reason: groups };
			const kind = files.length > 0 ? "named" : "whole";
			/** @type {SlotRuns["tally"]} */
			const tally = { ran: 0, peakKb: 0, samples: 0, loads: [] };
			const chargeMb = landerChargeMb(root, files);
			const ask = [sha, ...files].join("\n");
			const watched = watchMemoryShut(async () => {
				const place = refused?.ask === ask ? refused.place : undefined;
				const slot = await admit({
					chargeMb,
					named: kind === "named",
					queueLog,
					place,
				});
				refused = slot.ok ? null : { ask, place: slot.place };
				return slot;
			});
			const verdict = await runEach(groups, checkout, {
				admit: watched.admit,
				treePss,
				tally,
				beat,
			});
			if (tally.ran > 0)
				recordRun(root, {
					sha,
					kind,
					files: files.length,
					shards: kind === "whole" ? groups.length : 1,
					peakMb: Math.round(tally.peakKb / 1024),
					samples: tally.samples,
					load: meanLoad(tally.loads),
					cores: os.cpus().length,
					verdict: verdict.kind,
					tester: "local",
					suiteSeconds: localSeconds(tally.samples),
				});
			if (watched.shut !== null) recordHolders(root, sha, readPsRows());
			return verdict;
		},
	};
}

/**
 * @param {string} command
 * @param {string} root
 * @returns {import("./queue-lander.js").QueueTester}
 */
const commandTester = (command, root) => ({
	verdict: (_place, sha, files = []) =>
		new Promise((resolve) => {
			const child = spawn(
				"sh",
				["-c", `${command} "$@"`, "tester", sha, ...files],
				{ cwd: root, stdio: ["ignore", "pipe", "inherit"] },
			);
			let out = "";
			child.stdout.on("data", (chunk) => {
				out += chunk;
			});
			child.on("error", (err) =>
				resolve({
					kind: "unknown",
					reason: `tester did not start: ${err.message}`,
				}),
			);
			child.on("close", (code, signal) => {
				if (code === 0) resolve({ kind: "green" });
				else if (code === 1)
					resolve({
						kind: "red",
						files: out
							.split("\n")
							.map((l) => l.trim())
							.filter(Boolean),
					});
				else
					resolve({
						kind: "unknown",
						reason: `tester ended ${signal ?? `exit ${code}`}`,
					});
			});
		}),
});

module.exports = {
	commandTester,
	readLiveLanders,
	localTester,
	readRunsAt,
};
