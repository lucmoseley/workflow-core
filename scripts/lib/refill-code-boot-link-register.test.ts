// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { keptSpawn } from "./kept-spawn.js";
import {
	checkout,
	dir,
	git,
	gitEnv,
	loopProc,
	moreTicks,
	push,
	readLogLines,
	readTicks,
	refillCodeFixture,
	setLoopProc,
	startLoop,
	until,
} from "./refill-code-testkit.ts";

refillCodeFixture();

describe("the boot link (#3891)", () => {
	it("registers its worktree again where the registration goes, and adopts after (#5209)", async () => {
		const tree = path.dirname(path.dirname(await startLoop()));
		await moreTicks(1);
		const registered = () =>
			readLogLines().filter((l) => l.startsWith("registered "));
		expect(registered()).toEqual([]);
		fs.rmSync(git(tree, "rev-parse", "--absolute-git-dir"), {
			recursive: true,
		});
		await until(() => registered().length > 0, "the registration made again");
		expect(registered()[0]).toMatch(new RegExp(`^registered ${tree} `));
		expect(git(tree, "rev-parse", "--git-common-dir")).toBe(
			path.join(checkout, ".git"),
		);
		expect(git(tree, "status", "--porcelain")).toBe("");
		push({ "scripts/lib/marker.js": 'module.exports = "two";\n' });
		await until(() => readTicks().some((l) => l.includes(" two ")), "two");
	});

	it("registers its worktree again before a restart's first tick (#5209)", async () => {
		const program = await startLoop();
		const tree = path.dirname(path.dirname(program));
		loopProc?.kill("SIGKILL");
		fs.rmSync(git(tree, "rev-parse", "--absolute-git-dir"), {
			recursive: true,
		});
		fs.rmSync(path.join(dir, "log"));
		setLoopProc(
			keptSpawn("concurrent").spawn(process.execPath, [program, "run"], {
				env: { ...gitEnv, FIXTURE_DIR: dir },
				stdio: "ignore",
			}),
		);
		await until(() => readTicks().length > 0, "the first tick");
		expect(readLogLines()[0]).toMatch(
			new RegExp(
				`^registered ${tree} with git again: its registration .* is gone$`,
			),
		);
		push({ "scripts/lib/marker.js": 'module.exports = "two";\n' });
		await until(() => readTicks().some((l) => l.includes(" two ")), "two");
	});
});
