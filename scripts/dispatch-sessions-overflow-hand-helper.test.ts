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
	helperOf,
	expectHelperPrintsKey,
	sessionWorktree,
} = overflowFixture();

describe("an overflow seat (#2610)", () => {
	it("names the main checkout's helper when run by hand from a session worktree, so it outlives that worktree (#4425)", async () => {
		stub();
		const { main, worktree, dispatcher } = sessionWorktree();
		const r = throughLoop(1, overflowEnv(200), [], dispatcher);
		expect(r.failed).toBeNull();
		const [launch] = await readHeadlessLaunches(1);
		const helper = helperOf(launch);
		expect(helper).toContain(path.join(main, "scripts/lib/overflow-key.js"));
		fs.rmSync(worktree, { recursive: true });
		expectHelperPrintsKey(helper);
	});

	it("refuses a hand-run overflow launch from a session worktree whose main checkout holds no helper, naming the path (#4425)", () => {
		stub();
		const { main, dispatcher } = sessionWorktree({ mainCopy: false });
		const r = throughLoop(1, overflowEnv(200), [], dispatcher);
		expect(r.failed).toBe("exit 1");
		expect(r.out).toContain(
			`no key helper at ${path.join(main, "scripts/lib/overflow-key.js")}`,
		);
		expect(r.out).toContain("whose removal would strand the helper");
		expect(r.out).toContain("let the refill loop launch overflow sessions");
		expect(readAnyLaunches()).toEqual([]);
	});
});
