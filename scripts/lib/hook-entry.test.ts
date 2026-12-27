// @vitest-environment node

import path from "node:path";
import { expect, it } from "vitest";
import { keptSpawn } from "./kept-spawn.js";
import { signalStatus } from "./signal-status.js";

const ENTRY = JSON.stringify(path.join(__dirname, "hook-entry.js"));

it.each(["SIGINT", "SIGTERM", "SIGHUP"] as const)(
	"tells of a %s that landed while a synchronous child held the process, the first time it is asked (#8611)",
	(name) => {
		const askInsideAnEventCallback = `
const interrupted = require(${ENTRY}).catchSignals();
require("node:fs").stat(".", async () => {
	require("node:child_process").spawnSync("sh", ["-c", 'kill -s "$1" "$PPID"', "sh", ${JSON.stringify(name.slice(3))}]);
	console.log(await interrupted());
});`;
		const r = keptSpawn("signal").spawnSync(
			process.execPath,
			["-e", askInsideAnEventCallback],
			{ encoding: "utf8" },
		);
		expect(r.stderr).toBe("");
		expect(r.stdout.trim()).toBe(String(signalStatus(name)));
	},
);
