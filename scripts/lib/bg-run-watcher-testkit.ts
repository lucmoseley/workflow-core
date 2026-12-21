import { readFileSync } from "node:fs";
import { join } from "node:path";
import { KILLED_LIFETIME_S, root, shWaitFor } from "./bg-run-testkit.ts";
import { monotonicMs } from "./clock.js";
import { readText } from "./file-read.js";
import { shellQuote } from "./sh-quote.mts";
import { DEADLINE_ENV } from "./suite-ceiling.js";

export const monoS = () => Math.floor(monotonicMs() / 1000);

export const wedged = (name: string, ago: number, spawnDelayS = 0) => {
	const deadline = monoS() - ago;
	if (deadline < 0)
		throw new Error(
			`a deadline ${ago} s back is before this host's boot; pin WFC_BG_MONO`,
		);
	return [
		"run",
		name,
		"sh",
		"-c",
		[
			`sleep ${spawnDelayS}`,
			`setsid --fork sh -c ${shellQuote(`echo $$ > ${shellQuote(`${root}/group`)}; exec sleep ${KILLED_LIFETIME_S}`)}`,
			`sleep ${KILLED_LIFETIME_S} & echo $! > ${shellQuote(`${root}/child`)}`,
			shWaitFor(`[ -s ${shellQuote(`${root}/group`)} ]`),
			`echo "${deadline} $(cat ${shellQuote(`${root}/group`)})" > "$${DEADLINE_ENV}"`,
			"echo 'SUITE CEILING — the runner report'",
			"wait",
		].join("; "),
	];
};

export const readPid = (file: string) =>
	Number(readFileSync(join(root, file), "utf8"));

export const pollLines = (line: RegExp) => {
	const read = readText(join(root, "polls.log"));
	if (read.state === "unreadable") throw read.error;
	return read.state === "read"
		? read.data.split("\n").filter((l) => line.test(l))
		: [];
};

export const untilThreePasses = (line: string) =>
	shWaitFor(
		`[ "$(cat ${shellQuote(`${root}/polls.log`)} 2>/dev/null | grep -c ${shellQuote(line)})" -ge 3 ]`,
	);
