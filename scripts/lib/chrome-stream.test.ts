// @vitest-environment node

import { spawn } from "node:child_process";
import { expect, it } from "vitest";
import { startStreamChild } from "./chrome-stream.js";
import { noop } from "./noop.js";
import { sleepSync } from "./sleep-sync.mts";

// guess: a bash that only prints has ended well within it, #8515
const NEIGHBOUR_ENDS_MS = 60;
const CHILD_ENDS_MS = NEIGHBOUR_ENDS_MS * 2.5;
const HELD_MS = CHILD_ENDS_MS * 2;
const TURN_CAP_MS = HELD_MS * 20;

it("reads the last row of a child reaped with another process before its output is read (#8515)", async () => {
	const neighbour = spawn("bash", ["-c", "echo x"]);
	neighbour.stdout.once("data", () => sleepSync(HELD_MS));
	const run = startStreamChild(
		"bash",
		["-c", `sleep ${CHILD_ENDS_MS / 1000}; echo '{"type":"result"}'`],
		{},
		noop,
	);
	sleepSync(NEIGHBOUR_ENDS_MS);
	const { result } = await run.turn({ capMs: TURN_CAP_MS, graceMs: 0 });
	expect(result).toEqual({ type: "result" });
	expect(await run.exited).toEqual([0, null]);
});

it("ends though a process the child started still holds its stdout (#8515)", async () => {
	const run = startStreamChild("bash", ["-c", "sleep 30 & exit 3"], {}, noop);
	expect(await run.exited).toEqual([3, null]);
	run.signalGroup("SIGKILL");
});
