// @vitest-environment node
import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import { readProcStartOf } from "./lib/arbiter-proc.js";
import {
	CLOSE_ID,
	childDirFixture,
	close,
	closeStoreFixture,
	writeRecordFile,
} from "./lib/claude-child-testkit.ts";

childDirFixture();

describe("chrome-close", () => {
	closeStoreFixture();

	it("SIGKILLs a child still running after 5 s before it closes its tabs", () => {
		const child = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
		child.unref();
		writeRecordFile({
			childPid: child.pid,
			childStart: readProcStartOf(child.pid ?? 0),
		});
		expect(close(["--session", CLOSE_ID]).status).toBe(0);
		expect(readProcStartOf(child.pid ?? 0)).toBeNull();
	}, 15_000);
});
