import childProcess from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pendingFileOf } from "./after-commit-run-file.mts";
import { writeFileAtomic } from "./atomic-write.js";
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

function startDetached({ cwd, env, commit }: StartIo): Promise<void> {
	const gitDir = readHookGitDir(cwd, env);
	return new Promise((resolve, reject) => {
		let log: number | undefined;
		try {
			if (gitDir) log = fs.openSync(path.join(gitDir, LOG_FILE), "w");
			const child = childProcess.spawn(process.execPath, [RUNNER, commit], {
				cwd,
				env: scrubbedGitEnv(env),
				detached: true,
				stdio: ["ignore", log ?? "ignore", log ?? "ignore"],
			});
			child.once("spawn", () => {
				child.unref();
				const pid = child.pid;
				if (gitDir && pid !== undefined)
					ignoreFailure(() =>
						writeFileAtomic(
							pendingFileOf(gitDir, pid),
							JSON.stringify({ pid, commit, session: fromEnv(env) }),
						),
					);
				resolve();
			});
			child.once("error", reject);
		} catch (e) {
			reject(e);
		} finally {
			if (log !== undefined) {
				const fd = log;
				ignoreFailure(() => fs.closeSync(fd));
			}
		}
	});
}

export async function startAfterCommit(io: StartIo): Promise<string> {
	if (fromEnv(io.env)) {
		await startDetached(io);
		return "";
	}
	const r = childProcess.spawnSync(process.execPath, [RUNNER, io.commit], {
		cwd: io.cwd,
		env: scrubbedGitEnv(io.env),
		stdio: ["ignore", "inherit", "pipe"],
		encoding: "utf8",
		maxBuffer: CHILD_MAX_BUFFER,
	});
	if (r.error) throw r.error;
	return r.stderr ?? "";
}
