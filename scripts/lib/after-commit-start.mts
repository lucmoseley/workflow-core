import childProcess from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
	dropLedger,
	notePid,
	openLedger,
	takeLeftover,
} from "./after-commit-ledger.mts";
import { armedRows } from "./after-commit-rows.mts";
import { ignoreFailure } from "./caught.js";
import { CHILD_MAX_BUFFER } from "./child-buffer.mts";
import { scrubbedGitEnv } from "./git.js";
import { readHookGitDir } from "./hook-entry.js";
import { fromEnv } from "./session-id.js";

const RUNNER = path.join(import.meta.dirname, "..", "after-commit-run.mts");
const LOG_FILE = "wfc-after-commit.log";

interface StartIo {
	cwd: string;
	env: NodeJS.ProcessEnv;
	commit: string;
}

function startDetached(
	{ cwd, env, commit }: StartIo,
	ledger: string,
	log: string | null,
): Promise<void> {
	return new Promise((resolve, reject) => {
		let fd: number | undefined;
		try {
			if (log) fd = fs.openSync(log, "w");
			const child = childProcess.spawn(
				process.execPath,
				[RUNNER, commit, ledger],
				{
					cwd,
					env: scrubbedGitEnv(env),
					detached: true,
					stdio: ["ignore", fd ?? "ignore", fd ?? "ignore"],
				},
			);
			child.once("spawn", () => {
				const { pid } = child;
				if (pid !== undefined) ignoreFailure(() => notePid(ledger, pid));
				child.unref();
				resolve();
			});
			child.once("error", reject);
		} catch (e) {
			reject(e);
		} finally {
			if (fd !== undefined) {
				const open = fd;
				ignoreFailure(() => fs.closeSync(open));
			}
		}
	});
}

export async function startAfterCommit(io: StartIo): Promise<string> {
	const sid = fromEnv(io.env);
	const gitDir = readHookGitDir(io.cwd, io.env);
	const log = sid && gitDir ? path.join(gitDir, LOG_FILE) : null;
	const ledger = openLedger(io.cwd, sid, {
		commit: io.commit,
		armed: armedRows(io, io.commit).map((r) => r.id),
		log,
	});
	if (sid) {
		try {
			await startDetached(io, ledger, log);
		} catch (e) {
			dropLedger(ledger);
			throw e;
		}
		return "";
	}
	const run = childProcess.spawnSync(
		process.execPath,
		[RUNNER, io.commit, ledger],
		{
			cwd: io.cwd,
			env: scrubbedGitEnv(io.env),
			stdio: ["ignore", "inherit", "pipe"],
			encoding: "utf8",
			maxBuffer: CHILD_MAX_BUFFER,
		},
	);
	if (run.error) {
		dropLedger(ledger);
		throw run.error;
	}
	const left = takeLeftover(
		ledger,
		run.signal ? `the signal ${run.signal} stopped it` : undefined,
	);
	return `${run.stderr ?? ""}${left ? `${left.text}\n` : ""}`;
}
