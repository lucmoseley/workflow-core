// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { localTester } from "./local-tester.js";
import {
	BATCH0,
	commit,
	localTesterSandbox,
	recordingExec,
	tmp,
	work,
	write,
} from "./local-tester-testkit.ts";
import { admitted } from "./suite-slot-fake.ts";
import { LANDER_WORKTREE } from "./worktree-dirs.js";

localTesterSandbox();

it("installs once per lockfile through WFC_NPM, again only when it changes", async () => {
	const stub = path.join(tmp, "stub-npm");
	vi.stubEnv("WFC_NPM", stub);
	write("package-lock.json", '{"v":1}');
	const first = commit("lock v1");
	write("c.check.js", "");
	const sameLock = commit("same lock");
	write("package-lock.json", '{"v":2}');
	const changed = commit("lock v2");
	const { installs, exec } = recordingExec();
	const npm = () => installs.map((i) => i.bin);
	const tester = localTester({ root: work, admit: admitted().admit, exec });

	await tester.verdict(BATCH0, first);
	expect(npm()).toEqual([stub]);
	await tester.verdict(BATCH0, sameLock);
	expect(npm()).toEqual([stub]);
	await tester.verdict(BATCH0, changed);
	expect(npm()).toEqual([stub, stub]);
});

it("installs each tracked nested lockfile in its own directory, scripts off, before the test command runs (#5828)", async () => {
	vi.stubEnv("WFC_NPM", path.join(tmp, "stub-npm"));
	write("package-lock.json", '{"root":1}');
	write("plugin/package-lock.json", '{"plugin":1}');
	write(
		"a.check.js",
		`if (!require("node:fs").existsSync("plugin/node_modules")) throw new Error("no plugin install");`,
	);
	const nested = commit("nested lock");
	const { installs, exec } = recordingExec();
	const tester = localTester({ root: work, admit: admitted().admit, exec });

	expect(await tester.verdict(BATCH0, nested)).toEqual({ kind: "green" });
	const dirs = installs.map((i) => path.relative(work, i.cwd));
	expect(dirs).toEqual([LANDER_WORKTREE, path.join(LANDER_WORKTREE, "plugin")]);
	expect(installs[0]?.args).not.toContain("--ignore-scripts");
	expect(installs[1]?.args).toContain("--ignore-scripts");
});

it("stamps each lockfile's directory apart, so only the changed one reinstalls (#5828)", async () => {
	vi.stubEnv("WFC_NPM", path.join(tmp, "stub-npm"));
	write("package-lock.json", '{"root":1}');
	write("plugin/package-lock.json", '{"plugin":1}');
	const first = commit("both locks");
	write("c.check.js", "");
	const sameLocks = commit("same locks");
	write("plugin/package-lock.json", '{"plugin":2}');
	const pluginChanged = commit("plugin lock v2");
	const { installs, exec } = recordingExec();
	const tester = localTester({ root: work, admit: admitted().admit, exec });
	const plugin = () =>
		installs.filter((i) => path.basename(i.cwd) === "plugin").length;

	await tester.verdict(BATCH0, first);
	expect([installs.length, plugin()]).toEqual([2, 1]);
	await tester.verdict(BATCH0, sameLocks);
	expect([installs.length, plugin()]).toEqual([2, 1]);
	await tester.verdict(BATCH0, pluginChanged);
	expect([installs.length, plugin()]).toEqual([3, 2]);
});

it("gives install failed where a nested directory's install fails, and stamps one whose install made no node_modules (#5828)", async () => {
	vi.stubEnv("WFC_NPM", path.join(tmp, "stub-npm"));
	write("plugin/package-lock.json", '{"plugin":1}');
	write("empty/package-lock.json", '{"empty":1}');
	const locked = commit("nested locks");
	const ran: string[] = [];
	const exec = (bin: string, args: string[], cwd: string) => {
		if (args[0] !== "ci") {
			execFileSync(bin, args, { cwd, stdio: "ignore" });
			return;
		}
		ran.push(path.basename(cwd));
		if (path.basename(cwd) === "plugin") throw new Error("plugin ci exploded");
	};
	const tester = localTester({ root: work, admit: admitted().admit, exec });

	expect(await tester.verdict(BATCH0, locked)).toMatchObject({
		kind: "unknown",
		reason: expect.stringMatching(/^install failed: .*plugin ci exploded/),
	});
	expect(ran).toEqual(["empty", "plugin"]);
	await tester.verdict(BATCH0, locked);
	expect(ran).toEqual(["empty", "plugin", "plugin"]);
});

it("installs no lockfile git does not track, such as one inside a node_modules (#5828)", async () => {
	vi.stubEnv("WFC_NPM", path.join(tmp, "stub-npm"));
	write("plugin/package-lock.json", '{"plugin":1}');
	const tracked = commit("plugin lock");
	const { installs, exec } = recordingExec();
	const tester = localTester({ root: work, admit: admitted().admit, exec });
	const lander = path.join(work, LANDER_WORKTREE);
	await tester.verdict(BATCH0, tracked);
	fs.mkdirSync(path.join(lander, "node_modules", "dep"), { recursive: true });
	fs.writeFileSync(
		path.join(lander, "node_modules", "dep", "package-lock.json"),
		"{}",
	);
	fs.mkdirSync(path.join(lander, "stray"), { recursive: true });
	fs.writeFileSync(path.join(lander, "stray", "package-lock.json"), "{}");

	installs.length = 0;
	write("c.check.js", "");
	await tester.verdict(BATCH0, commit("again"));
	expect(installs).toEqual([]);
});
