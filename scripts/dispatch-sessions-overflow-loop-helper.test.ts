// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { overflowFixture } from "./lib/dispatch-sessions-overflow-testkit.ts";

const {
	overflowEnv,
	stub,
	throughLoop,
	readHeadlessLaunches,
	readAnyLaunches,
	loopCodeTip,
	helperOf,
	expectHelperPrintsKey,
} = overflowFixture();

describe("an overflow seat (#2610)", () => {
	it("names a helper that still prints the key once the loop removes the code worktree it launched from (#4392)", async () => {
		stub();
		const env = overflowEnv(200);
		const { codeDir, tip, dispatcher } = loopCodeTip(env);
		fs.symlinkSync(path.resolve(__dirname, ".."), `${codeDir}.current`);
		const r = throughLoop(1, env, [], dispatcher);
		expect(r.failed).toBeNull();
		const [launch] = await readHeadlessLaunches(1);
		const helper = helperOf(launch);
		expect(helper).not.toContain(".refill-loop-code/");
		fs.rmSync(tip, { recursive: true });
		expectHelperPrintsKey(helper);
	});

	it("refuses an overflow launch from a loop code worktree whose boot link names no helper, naming the path (#4392)", () => {
		stub();
		const env = overflowEnv(200);
		const { codeDir, dispatcher } = loopCodeTip(env);
		const r = throughLoop(1, env, [], dispatcher);
		expect(r.failed).toBe("exit 1");
		expect(r.out).toContain(
			`no key helper at ${codeDir}.current/scripts/lib/overflow-key.js`,
		);
		expect(r.out).toContain("the next tick launches");
		expect(readAnyLaunches()).toEqual([]);
	});
});
