import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { recordRed, TYPECHECK_ROW } from "./after-commit-notice-host.mts";
import { caught } from "./caught.js";
import { NO_TIMEOUT, spawnRaw } from "./child-spawn.js";
import { EMPTY_TREE, scrubbedGitEnv, spawnGitSync } from "./git.js";
import type {
	HookIo,
	ProgramResult,
	Programs,
	RunIo,
	StepResult,
} from "./post-commit-steps.js";
import {
	buildPrograms,
	buildRunIo,
	newSharedFaultsRow,
	PROGRAM_FILES,
	PROGRAMS,
	touchedByRow,
} from "./post-commit-steps.js";
import { armed } from "./precommit-arm.js";
import type { Row, StagedEntry } from "./precommit-dispatch.js";
import { dispatch } from "./precommit-dispatch.js";
import type { QueueExitReason } from "./queue-exit-log.js";
import {
	BACKGROUND_ENV,
	queueExitLogger,
	SEED_MARK_ENV,
	SEED_OUTCOME_ENV,
	tscSeedLogPath,
} from "./queue-exit-log.js";
import { coreRoot } from "./script-path.js";
import { fromEnv } from "./session-id.js";
import { statusSignal } from "./signal-status.js";
import { SUITE_NOT_RUN_EXIT } from "./suite-output.js";
import { SHADOW_LOG_FLAG } from "./touched-by.js";
import type { SeedOutcome } from "./tsc-seed.mts";
import { readCommandFor } from "./workflow-core-config.js";

type AfterIo = RunIo & {
	committedTree: () => string;
	committedCode?: () => string;
	interrupted: () => Promise<number | null>;
};

type AfterResult = StepResult & { stopped?: true };

type AfterRow = Row & {
	script: string;
	run: (io: AfterIo, programs: Programs) => AfterResult | Promise<AfterResult>;
};

const SILENT: ProgramResult = Object.freeze({
	exit: 0,
	stdout: "",
	stderr: "",
});

function spawnIn(
	file: string,
	args: string[],
	cwd: string,
	env: NodeJS.ProcessEnv,
): AfterResult {
	const r = spawnRaw(file, args, {
		cwd,
		env: scrubbedGitEnv(env),
		stdio: ["ignore", "pipe", "pipe"],
		timeout: NO_TIMEOUT,
	});
	if (r.error) throw r.error;
	if (r.signal !== null || (r.status !== null && statusSignal(r.status)))
		return { ...SILENT, stopped: true };
	return { exit: r.status ?? 2, stdout: r.stdout, stderr: r.stderr };
}

const buildNotice = (text: string): AfterResult => ({
	exit: 0,
	stdout: "",
	stderr: `after-commit: ${text}`,
});

const buildFaultLines = (faults: string[]) =>
	faults
		.map((f) => `after-commit: this type-check's build info ${f}\n`)
		.join("");

// workflow-core#6387
async function seededRun(io: AfterIo, command: string): Promise<AfterResult> {
	const { capKilledIn, NO_STORE, seedStoreOf, seedTree, storeTree } =
		await import("./tsc-seed.mts");
	const { buildInfosCurrent } = await import("./tsc-slot.js");
	const tree = io.committedTree();
	const commit = io.readCommitted();
	const store = seedStoreOf(io);
	const faults: string[] = [];
	const seeded = store ? seedTree(store, io, { commit, tree }) : null;
	if (seeded?.outcome === "copy failed")
		faults.push(`could not be seeded: ${seeded.fault}`);
	const seed: SeedOutcome = seeded?.outcome ?? NO_STORE;
	const warm =
		seeded?.outcome === "seeded" &&
		buildInfosCurrent(
			tree,
			seeded.files.map((rel) => path.join(tree, rel)),
		);
	const signalledBeforeStart = (await io.interrupted()) !== null;
	if (signalledBeforeStart)
		return { ...SILENT, stopped: true, stderr: buildFaultLines(faults) };
	const since = Date.now();
	const markDir = fs.mkdtempSync(path.join(os.tmpdir(), "wfc-tsc-seed-"));
	const mark = path.join(markDir, "logged");
	let r: AfterResult;
	let unlogged = "";
	try {
		r = spawnIn(
			"sh",
			["-c", 'sh -c "$1" </dev/null 2>&1', "sh", command],
			tree,
			{ ...io.env, [SEED_OUTCOME_ENV]: seed, [SEED_MARK_ENV]: mark },
		);
		if (!fs.existsSync(mark)) unlogged = logUnqueuedSeed(io, { seed, warm, r });
	} finally {
		fs.rmSync(markDir, { recursive: true, force: true });
	}
	if (
		store &&
		!r.stopped &&
		r.exit !== SUITE_NOT_RUN_EXIT &&
		!capKilledIn(r.stdout)
	) {
		const fault = storeTree(store, {
			commit,
			tree,
			env: io.env,
			...(r.exit !== 0 && { since }),
		});
		if (fault) faults.push(`could not be kept: ${fault}`);
	}
	return {
		...r,
		stderr: `${buildFaultLines(faults)}${unlogged}`,
	};
}

// workflow-core#7499
function logUnqueuedSeed(
	io: AfterIo,
	{ seed, warm, r }: { seed: SeedOutcome; warm: boolean; r: AfterResult },
): string {
	let unlogged = "";
	queueExitLogger({
		file: tscSeedLogPath(io.cwd),
		kind: "tsc",
		session: fromEnv(io.env),
		label: "after-commit",
		err: {
			write: (text: string) => {
				unlogged += text;
			},
		},
		env: { ...io.env, [BACKGROUND_ENV]: "1", [SEED_OUTCOME_ENV]: seed },
	})(unqueuedReason(r), 0, { warm });
	return unlogged;
}

function unqueuedReason(r: AfterResult): QueueExitReason {
	if (r.stopped) return "killed";
	return r.exit === SUITE_NOT_RUN_EXIT ? "refused" : "opened";
}

async function typecheckRow(io: AfterIo): Promise<AfterResult> {
	let command: string | null;
	try {
		command = readCommandFor("typecheck", {
			root: io.cwd,
			rev: io.readCommitted(),
		});
	} catch (err) {
		const notice = buildNotice(
			`the committed config could not be read, so nothing type-checked this commit: ${caught(err).message}\n`,
		);
		return { ...notice, stdoutIfInterrupted: "" };
	}
	if (!command) return SILENT;
	const r = await seededRun(io, command);
	const told = verdictOf(io, command, r);
	return { ...told, stderr: `${told.stderr}${r.stderr}` };
}

function verdictOf(io: AfterIo, command: string, r: AfterResult): AfterResult {
	if (r.exit === 0) return { ...r, stderr: "" };
	if (r.exit === SUITE_NOT_RUN_EXIT)
		return buildNotice(
			`\`${command}\` was refused before it ran (exit ${SUITE_NOT_RUN_EXIT}), so nothing type-checked this commit:\n${r.stdout}`,
		);
	const sid = fromEnv(io.env);
	if (sid) {
		recordRed(io.cwd, sid, { command, output: r.stdout });
		return SILENT;
	}
	return buildNotice(
		`\`${command}\` is RED on the committed tree — reporting only, the commit stands. ci.yml's Typecheck step is the gate.\n${r.stdout}`,
	);
}

const buildCheckerRow = (
	id: string,
	script: string,
	at: (io: AfterIo) => { args: string[]; cwd: string },
): AfterRow => ({
	id,
	script,
	arm: { always: true },
	policy: "warn",
	quietPass: true,
	run: (io) => {
		const { args, cwd } = at(io);
		return spawnIn(
			process.execPath,
			[path.join(io.committedCode?.() ?? coreRoot(io.env), script), ...args],
			cwd,
			io.env,
		);
	},
});

function touchedByCommitted(script: string, extra?: string[]): AfterRow["run"] {
	const row = touchedByRow(script, extra);
	return (io, programs) =>
		row({ ...io, readTopLevel: io.committedTree }, programs);
}

function parentOf(io: AfterIo): string {
	const r = spawnGitSync(
		["rev-parse", "--verify", "-q", `${io.readCommitted()}^`],
		{ cwd: io.cwd, env: io.env, encoding: "utf8" },
	);
	return r.status === 0 ? String(r.stdout).trim() : EMPTY_TREE;
}

const AFTER_ROWS: AfterRow[] = [
	{
		id: "new-shared-faults",
		script: `scripts/${PROGRAM_FILES.newSharedFaults}`,
		arm: { always: true },
		policy: "warn",
		run: newSharedFaultsRow,
	},
	{
		id: "instruction-surface",
		script: `scripts/${PROGRAM_FILES.instructionSurface}`,
		arm: { always: true },
		policy: "warn",
		run: touchedByCommitted(PROGRAM_FILES.instructionSurface),
	},
	{
		id: "guard-registry",
		script: `scripts/${PROGRAM_FILES.guardRegistry}`,
		arm: { always: true },
		policy: "warn",
		run: touchedByCommitted(PROGRAM_FILES.guardRegistry, [SHADOW_LOG_FLAG]),
	},
	{
		id: TYPECHECK_ROW,
		script: "scripts/lib/after-commit-rows.mts",
		arm: { pattern: /\.(js|ts|tsx|mts)$|^tsconfig\.json$/ },
		policy: "warn",
		run: typecheckRow,
	},
	buildCheckerRow(
		"user-settings-drift",
		"scripts/check-user-settings-drift.js",
		(io) => ({
			args: ["--warn"],
			cwd: io.cwd,
		}),
	),
	buildCheckerRow(
		"code-standards",
		"scripts/check-code-standards.js",
		(io) => ({
			args: ["--touching", parentOf(io), "--warn"],
			cwd: io.committedTree(),
		}),
	),
];

function readCommitPaths(io: HookIo, commit: string): StagedEntry[] {
	const r = spawnGitSync(
		[
			"diff-tree",
			"--no-commit-id",
			"--name-status",
			"--no-renames",
			"-r",
			"--root",
			"-z",
			commit,
		],
		{ cwd: io.cwd, env: io.env, encoding: "utf8" },
	);
	if (r.status !== 0 || r.error)
		throw new Error("could not read the commit's paths from git");
	const fields = String(r.stdout).split("\0").slice(0, -1);
	const entries: StagedEntry[] = [];
	for (let i = 0; i + 1 < fields.length; i += 2)
		entries.push({ status: String(fields[i]), path: String(fields[i + 1]) });
	return entries;
}

const existsIn =
	(io: HookIo) =>
	(rel: string): boolean =>
		fs.existsSync(path.join(io.cwd, rel));

export function armedRows(io: HookIo, commit: string): AfterRow[] {
	const paths = readCommitPaths(io, commit);
	return AFTER_ROWS.filter((row) => armed(row.arm, paths, [], existsIn(io)));
}

export const rowsNamed = (ids: string[]): AfterRow[] =>
	AFTER_ROWS.filter((row) => ids.includes(row.id));

// workflow-core#8724
async function settled(
	step: () => AfterResult | Promise<AfterResult>,
	io: AfterIo,
): Promise<AfterResult> {
	let result: AfterResult;
	try {
		result = await step();
	} catch (e) {
		if ((await io.interrupted()) === null) throw e;
		return { ...SILENT, stopped: true };
	}
	const stdout = result.stdoutIfInterrupted;
	if (stdout === undefined || (await io.interrupted()) === null) return result;
	return { exit: 0, stdout, stderr: "", stopped: true };
}

export function runAfterCommit(
	io: HookIo,
	{
		commit,
		write,
		interrupted,
		committedTree,
		committedCode,
		rows,
		programs = committedCode
			? buildPrograms(() => path.join(committedCode(), "scripts"))
			: PROGRAMS,
		ran,
		stopped,
	}: {
		commit: string;
		write: (fd: number, text: string) => void;
		interrupted: () => Promise<number | null>;
		committedTree: () => string;
		committedCode?: () => string;
		rows: AfterRow[];
		programs?: Programs;
		ran: (id: string) => void;
		stopped: (id: string) => void;
	},
): Promise<number> {
	const run: AfterIo = {
		...buildRunIo(io),
		readCommitted: () => commit,
		committedTree,
		committedCode,
		interrupted,
	};
	return dispatch({
		rows,
		gates: "all",
		voice: { hook: "after-commit", noun: "step" },
		ports: {
			staged: () => readCommitPaths(io, commit),
			computed: () => [],
			exists: existsIn(io),
			load: (row) => async () => {
				const result = await settled(() => row.run(run, programs), run);
				if (result.stopped) stopped(row.id);
				else ran(row.id);
				return result;
			},
			write,
			interrupted,
		},
	});
}
