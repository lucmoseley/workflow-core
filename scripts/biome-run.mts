#!/usr/bin/env node
// cli-args-exempt: workflow-core#7313

import { spawnSync } from "node:child_process";
import {
	biomeCommand,
	buildNotStartedMessage,
	buildSignalDeathMessage,
	deathSignal,
} from "./lib/biome-launch.mts";
import { awaitBiomeRoom } from "./lib/biome-wait.mts";
import { caught } from "./lib/caught.js";

const RETRY = "not the files' content: run it again once memory recovers";

export async function main(argv: string[]): Promise<number> {
	const room = await awaitBiomeRoom({
		onWait: (line) => process.stderr.write(`biome-run: ${line}\n`),
		route: "run",
		retry: RETRY,
	});
	if (!room.ok) return reportBroken(room.reason);
	const r = spawnSync(biomeCommand(process.cwd()), argv, { stdio: "inherit" });
	if (r.error)
		return reportBroken(
			buildNotStartedMessage(r.error.message, "run it again"),
		);
	const signal = deathSignal(r);
	if (signal) return reportBroken(buildSignalDeathMessage(signal, RETRY));
	return r.status ?? 1;
}

function reportBroken(e: unknown): number {
	process.stderr.write(
		`biome-run: ${typeof e === "string" ? e : caught(e).message}\n`,
	);
	return 2;
}

if (import.meta.main)
	main(process.argv.slice(2)).then(
		(code) => {
			process.exitCode = code;
		},
		(e: unknown) => {
			process.exitCode = reportBroken(e);
		},
	);
