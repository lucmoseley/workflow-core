import os from "node:os";
import { NO_TIMEOUT, spawnRaw } from "./child-spawn.js";

const KILLED = 128 + os.constants.signals.SIGKILL;

const SHOW_STDERR =
	'{ { "$@" 2>&1 >&5 3>&- 4>&- 5>&-; echo "$?" >&3; } | tee /dev/fd/6 6>&1 >&2 | cat >&4; } 5>&1';

export function spawnShown(
	file: string,
	args: string[],
	options: { cwd: string; env: NodeJS.ProcessEnv },
) {
	const r = spawnRaw("sh", ["-c", SHOW_STDERR, "sh", file, ...args], {
		timeout: NO_TIMEOUT,
		...options,
		stdio: ["ignore", "pipe", "inherit", "pipe", "pipe"],
	});
	const said = r.output?.[3]?.trim() ?? "";
	const status = said === "" ? KILLED : Number(said);
	return {
		status,
		stdout: r.stdout,
		stderr: r.output?.[4] ?? "",
		unfinished:
			status === KILLED
				? (r.error?.message ?? `killed by ${r.signal ?? "SIGKILL"}`)
				: null,
	};
}
