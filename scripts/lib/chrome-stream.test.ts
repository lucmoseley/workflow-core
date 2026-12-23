// @vitest-environment node

import { spawn } from "node:child_process";
import { expect, it } from "vitest";
import { startStreamChild } from "./chrome-stream.js";
import { noop } from "./noop.js";
import { sleepSync } from "./sleep-sync.mts";

it("reads the last row of a child reaped with another process before its output is read (#8515)", async () => {
	const neighbour = spawn("bash", ["-c", "echo x"]);
	neighbour.stdout.once("data", () => sleepSync(300));
	const run = startStreamChild(
		"bash",
		["-c", `sleep 0.15; echo '{"type":"result"}'`],
		{},
		noop,
	);
	sleepSync(60);
	const { result } = await run.turn({ capMs: 5000, graceMs: 0 });
	expect(result).toEqual({ type: "result" });
	expect(await run.exited).toEqual([0, null]);
});

it("ends though a process the child started still holds its stdout (#8515)", async () => {
	const run = startStreamChild("bash", ["-c", "sleep 30 & exit 3"], {}, noop);
	expect(await run.exited).toEqual([3, null]);
	run.signalGroup("SIGKILL");
});
