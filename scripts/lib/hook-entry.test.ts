// @vitest-environment node

import path from "node:path";
import { expect, it } from "vitest";
import { keptSpawn } from "./kept-spawn.js";
import { signalStatus } from "./signal-status.js";

const ENTRY = JSON.stringify(path.join(__dirname, "hook-entry.js"));

function askAfterChild(childScript: string) {
	const askInsideAnEventCallback = `
const interrupted = require(${ENTRY}).catchSignals();
require("node:fs").stat(".", async () => {
	require("node:child_process").spawnSync("sh", ["-c", ${JSON.stringify(childScript)}]);
	console.log(await interrupted());
});`;
	const r = keptSpawn("signal").spawnSync(
		process.execPath,
		["-e", askInsideAnEventCallback],
		{ encoding: "utf8" },
	);
	expect(r.stderr).toBe("");
	return r.stdout.trim();
}

it.each(["SIGINT", "SIGTERM", "SIGHUP"] as const)(
	"tells of a %s that landed while a synchronous child held the process, the first time it is asked (#8611)",
	(name) => {
		expect(askAfterChild(`kill -s ${name.slice(3)} "$PPID"`)).toBe(
			String(signalStatus(name)),
		);
	},
);

it("tells of no signal where none landed while a synchronous child held the process (#8611)", () => {
	expect(askAfterChild("exit 0")).toBe("null");
});
