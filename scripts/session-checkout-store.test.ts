// @vitest-environment node

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import vitestConfig from "../vitest.config.ts";
import { isUnder } from "./lib/is-under.mts";
import {
	buildBashPayload,
	dispatchCoreOutput,
} from "./lib/pretool-guard-testkit.ts";
import { exitCodeOf } from "./lib/process-fixture.ts";
import {
	checkoutPerCase,
	checkoutRe,
	git,
	landOnOrigin,
	main,
	npmCalls,
	npmStub,
	readInstalls,
	removeTree,
	run,
	storeOf,
	stores,
	tmp,
	worktree,
} from "./lib/session-checkout-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";
import { waitUntil } from "./lib/wait-for.ts";

checkoutPerCase();

it("names a failed warm build in each no-build refusal until a build succeeds, which clears it (#4318)", () => {
	fs.writeFileSync(
		npmStub,
		"#!/bin/sh\necho registry unreachable >&2\nexit 7\n",
	);

	const failed = run(main, "warm");
	const refused = run(main, "launch-dir", "--no-build", "/implement 4318");

	expect(failed.status).toBe(1);
	expect(refused.status).toBe(1);
	expect(refused.stderr).toMatch(
		new RegExp(
			`^session checkout: no dependency store stands for this lockfile yet \\([0-9a-f]{16}\\), and this cut builds none; its last build failed — npm ci exited 7 in \\S+ — its output is above; fix the lockfile or the network, then attach again — so no tick launches this member until a warm pass \\(\`node ${checkoutRe()} warm\`\\) builds it\n$`,
		),
	);

	fs.writeFileSync(
		npmStub,
		`#!/bin/sh\nmkdir node_modules && cp package-lock.json node_modules/lock && pwd >> ${shellQuote(npmCalls)}\n`,
	);
	expect(run(main, "warm").status).toBe(0);
	expect(run(main, "launch-dir", "--no-build", "/implement 4318").status).toBe(
		0,
	);
	expect(fs.readdirSync(stores()).filter((n) => n.endsWith(".failed"))).toEqual(
		[],
	);
});

it("names a warm pass that failed before any build in each no-build refusal until a warm pass succeeds (#5908)", () => {
	const url = git(main, "remote", "get-url", "origin");
	git(main, "remote", "set-url", "origin", path.join(tmp, "no-such-origin"));
	const failed = run(main, "warm");
	git(main, "remote", "set-url", "origin", url);
	const refused = run(main, "launch-dir", "--no-build", "/implement 5908");

	expect(failed.status).toBe(1);
	expect(refused.status).toBe(1);
	expect(refused.stderr).toMatch(
		new RegExp(
			`^session checkout: no dependency store stands for this lockfile yet \\([0-9a-f]{16}\\), and this cut builds none; its last warm pass failed — [^\\n]*no-such-origin[^\\n]* — so no tick launches this member until a warm pass \\(\`node ${checkoutRe()} warm\`\\) builds it\n$`,
		),
	);

	expect(run(main, "warm").status).toBe(0);
	expect(run(main, "launch-dir", "--no-build", "/implement 5908").status).toBe(
		0,
	);
	expect(fs.existsSync(path.join(stores(), ".warm.failed"))).toBe(false);
});

it("leaves a live builder of origin/main's store to finish when warming, running no install of its own", () => {
	expect(run(main, "warm").status).toBe(0);
	const key = String(fs.readdirSync(stores()).find((n) => !n.startsWith(".")));
	removeTree(path.join(stores(), key));
	fs.writeFileSync(npmCalls, "");
	const holder = spawn("sleep", ["60"], { stdio: "ignore" });
	fs.writeFileSync(
		path.join(stores(), `.build-${key}.lock`),
		`${holder.pid}\n`,
	);

	const r = run(main, "warm");
	holder.kill();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stderr).toBe(
		`session checkout: origin/main's lockfile uses ${path.join(stores(), key)}, which another process is building\n`,
	);
	expect(readInstalls()).toEqual([]);
});

it("re-attaches a worktree whose work changed the lockfile to a store built for it, from any directory in it, leaving the old store as it was", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	const before = storeOf("one");
	fs.writeFileSync(path.join(dir, "package-lock.json"), "lock-3\n");
	fs.mkdirSync(path.join(dir, "sub"));

	const r = run(path.join(dir, "sub"), "attach");

	expect(r.status, r.stderr).toBe(0);
	expect(r.stderr).toContain(`${dir} uses `);
	const after = storeOf("one");
	expect(after).not.toBe(before);
	expect(fs.readFileSync(path.join(after, "lock"), "utf8")).toBe("lock-3\n");
	expect(fs.readFileSync(path.join(before, "lock"), "utf8")).toBe("lock-1\n");
	expect(git(dir, "status", "--porcelain")).toBe("M package-lock.json");
});

it("leaves a built store read-only, so nothing run in a worktree writes under it", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const link = path.join(worktree("one"), "node_modules");

	expect(() => fs.mkdirSync(path.join(link, ".vite-temp"))).toThrow(/EACCES/);
	expect(() => fs.writeFileSync(path.join(link, "lock"), "x")).toThrow(
		/EACCES/,
	);
	expect(fs.readFileSync(path.join(link, "lock"), "utf8")).toBe("lock-1\n");
	expect(vitestConfig.cacheDir).toBeTypeOf("string");
	const treeRoot = path.resolve(__dirname, "..");
	const cache = path.resolve(treeRoot, String(vitestConfig.cacheDir));
	expect(isUnder(cache, [treeRoot], path.sep)).toBe(true);
	expect(path.relative(treeRoot, cache).split(path.sep)).not.toContain(
		"node_modules",
	);
});

it("refuses an install aimed at a cut worktree with the re-attach route, and lets the lockfile-only change through", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const config = path.join(tmp, "config");
	fs.mkdirSync(config);
	const guard = (command: string) =>
		dispatchCoreOutput(
			"guard-npm-install",
			{ ...buildBashPayload(command, "test"), cwd: worktree("one") },
			{ project: main, config, cwd: main, env: { WFC_NPM: npmStub } },
		);

	const refused = guard("npm install");

	expect(refused?.permissionDecision).toBe("deny");
	expect(refused?.permissionDecisionReason).toContain(
		`would write through ${worktree("one")}/node_modules, a link to ${storeOf("one")}`,
	);
	expect(refused?.permissionDecisionReason).toMatch(
		/--package-lock-only`.*then `node \S*session-checkout\.js attach`/,
	);
	expect(guard("npm install --package-lock-only")).toBeNull();
});

it("attaches a worktree named on the command line", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	fs.writeFileSync(path.join(worktree("one"), "package-lock.json"), "lock-4\n");

	const r = run(main, "attach", worktree("one"));

	expect(r.status, r.stderr).toBe(0);
	expect(fs.readFileSync(path.join(storeOf("one"), "lock"), "utf8")).toBe(
		"lock-4\n",
	);
});

it("waits on a live builder of the same store and reuses what it built, running no second install", async () => {
	expect(run(main, "cut", "one").status).toBe(0);
	fs.writeFileSync(path.join(worktree("one"), "package-lock.json"), "lock-5\n");
	const key = String(fs.readdirSync(stores()).find((n) => !n.startsWith(".")));
	removeTree(path.join(stores(), key));
	const lock = path.join(stores(), `.build-${key}.lock`);
	const built = path.join(stores(), key, "node_modules");
	const holder = spawn(
		"sh",
		[
			"-c",
			`echo $$ > ${shellQuote(lock)}; sleep 1; mkdir -p ${shellQuote(built)}; rm ${shellQuote(lock)}`,
		],
		{ stdio: "ignore" },
	);
	const exited = exitCodeOf(holder);
	await waitUntil("the holder to take the lock", () => fs.existsSync(lock));
	fs.writeFileSync(npmCalls, "");
	fs.writeFileSync(path.join(worktree("one"), "package-lock.json"), "lock-1\n");

	const r = run(worktree("one"), "attach");
	await exited;

	expect(r.status, r.stderr).toBe(0);
	expect(storeOf("one")).toBe(fs.realpathSync(built));
	expect(readInstalls()).toEqual([]);
});

it("takes over a build lock whose holder is dead", () => {
	expect(run(main, "cut", "probe").status).toBe(0);
	const key = String(fs.readdirSync(stores()).find((n) => !n.startsWith(".")));
	removeTree(path.join(stores(), key));
	const lock = path.join(stores(), `.build-${key}.lock`);
	const dead = spawnSync("sh", ["-c", "echo $$"], { encoding: "utf8" });
	fs.writeFileSync(lock, dead.stdout);
	fs.writeFileSync(npmCalls, "");

	const r = run(main, "cut", "one");

	expect(r.status, r.stderr).toBe(0);
	expect(readInstalls()).toHaveLength(1);
	expect(fs.existsSync(lock)).toBe(false);
});

it("refuses a name a worktree already holds, and a name that is no session name, each with its way out", () => {
	expect(run(main, "cut", "one").status).toBe(0);

	const again = run(main, "cut", "one");
	const dotted = run(main, "cut", ".dep-stores");

	expect(again.status).toBe(1);
	expect(again.stderr).toContain("already exists — pick another session name");
	expect(dotted.status).toBe(1);
	expect(dotted.stderr).toContain("is no session name: letters, digits");
});

it("refuses to attach the main checkout, and a worktree whose node_modules is a real directory", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const link = path.join(worktree("one"), "node_modules");
	fs.rmSync(link);
	fs.mkdirSync(link);

	const onMain = run(main, "attach");
	const onDir = run(worktree("one"), "attach");

	expect(onMain.status).toBe(1);
	expect(onMain.stderr).toContain("run attach from a session worktree");
	expect(onDir.status).toBe(1);
	expect(onDir.stderr).toContain("move it aside, then attach again");
});

it("attaches nothing to a worktree with no lockfile", () => {
	landOnOrigin({ "package-lock.json": "" });
	git(path.join(tmp, "other"), "rm", "-q", "package-lock.json");
	git(path.join(tmp, "other"), "commit", "-qm", "drop lock");
	git(path.join(tmp, "other"), "push", "-q", "origin", "HEAD:main");

	const r = run(main, "cut", "one");

	expect(r.status, r.stderr).toBe(0);
	expect(fs.existsSync(path.join(worktree("one"), "node_modules"))).toBe(false);
	expect(readInstalls()).toEqual([]);
});

it("exits 2 on a usage error", () => {
	expect(run(main, "cut").status).toBe(2);
	expect(run(main, "attach", "a", "b").status).toBe(2);
});

it("names the program, not the lockfile or the network, where an install exits 0 but builds nothing (#4261)", () => {
	fs.writeFileSync(npmStub, "#!/bin/sh\nexit 0\n");

	const r = run(main, "cut", "one");

	expect(r.status).toBe(1);
	expect(r.stderr).toMatch(
		/the install left no node_modules in \S+ — check what WFC_NPM or npm names, then attach again/,
	);
	expect(r.stderr).not.toContain("the network");
});

it("leaves no worktree and no store behind where the install fails, only the failure's record, and says how to retry", () => {
	fs.writeFileSync(npmStub, "#!/bin/sh\nexit 7\n");

	const r = run(main, "cut", "one");

	expect(r.status).toBe(1);
	expect(r.stderr).toContain("npm ci exited 7");
	expect(r.stderr).toContain("then attach again");
	expect(fs.existsSync(worktree("one"))).toBe(false);
	const left = fs.readdirSync(stores());
	expect(left).toEqual([
		expect.stringMatching(/^\.build-[0-9a-f]{16}\.failed$/),
	]);
	expect(
		fs.readFileSync(path.join(stores(), String(left[0])), "utf8"),
	).toContain("npm ci exited 7");
	expect(git(main, "worktree", "list")).not.toContain("one");
});
