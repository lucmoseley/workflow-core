// @vitest-environment node

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import {
	checkoutPerCase,
	checkoutRe,
	cutDir,
	git,
	landOnOrigin,
	listWorktrees,
	main,
	readInstalls,
	run,
	storeOf,
	tmp,
	worktree,
} from "./lib/session-checkout-testkit.ts";
import {
	breakCanaryPath,
	editSettings,
	seedCanary,
} from "./lib/settings-lockout-testkit.ts";

checkoutPerCase();

it("cuts a worktree detached at a freshly fetched origin/main under the worktrees folder", () => {
	const ahead = landOnOrigin({ "elsewhere.txt": "y" });

	const r = run(main, "cut", "brisk-otter");

	expect(r.status, r.stderr).toBe(0);
	const dir = worktree("brisk-otter");
	expect(r.stdout).toBe(`${dir}\n`);
	expect(git(dir, "rev-parse", "HEAD")).toBe(ahead);
	expect(git(dir, "rev-parse", "origin/main")).toBe(ahead);
	expect(() => git(dir, "symbolic-ref", "-q", "HEAD")).toThrow();
	expect(git(main, "worktree", "list", "--porcelain")).toContain(
		`worktree ${dir}\n`,
	);
});

it("gives a launch a worktree named for its prompt where the repository lands through queue refs (#4245)", () => {
	const ahead = landOnOrigin({ "elsewhere.txt": "y" });

	const first = run(main, "launch-dir", "/implement 4245");
	const second = run(main, "launch-dir", "/implement 4245");

	const dirs = [first, second].map((r) => {
		expect(r.status, r.stderr).toBe(0);
		const dir = r.stdout.trim();
		expect(path.dirname(dir)).toBe(path.join(main, ".claude", "worktrees"));
		expect(path.basename(dir)).toMatch(/^implement-4245-[0-9a-f]{6}$/);
		expect(git(dir, "rev-parse", "HEAD")).toBe(ahead);
		return dir;
	});
	expect(dirs[1]).not.toBe(dirs[0]);
});

it("gives a launch --into an existing session worktree that worktree, uncut and its work kept (#4385)", () => {
	const dead = cutDir("dead-one");
	fs.writeFileSync(path.join(dead, "half-done.txt"), "uncommitted");

	const r = run(main, "launch-dir", "--into", dead, "/implement 4385");

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).toBe(`${dead}\n`);
	expect(fs.readFileSync(path.join(dead, "half-done.txt"), "utf8")).toBe(
		"uncommitted",
	);
	expect(listWorktrees()).toEqual(["dead-one"]);
});

it("refuses a launch --into a worktree a live process still works in, naming its pid (#4385)", () => {
	const dead = cutDir("still-held");
	const holder = spawn("sh", ["-c", "sleep 60"], {
		cwd: dead,
		stdio: "ignore",
	});
	try {
		const r = run(main, "launch-dir", "--into", dead, "/implement 4385");

		expect(r.status).toBe(1);
		expect(r.stdout).toBe("");
		expect(r.stderr).toContain(
			`session checkout: a live process still works in ${dead} (pid ${holder.pid}`,
		);
	} finally {
		holder.kill();
	}
});

it("refuses a launch --into a worktree whose own canary line cannot start, naming the line and its restore, and admits it restored (#4752)", () => {
	git(main, "merge", "-q", "--ff-only", "origin/main");
	git(main, "add", ...seedCanary(main));
	git(main, "commit", "-qm", "canary");
	git(main, "push", "-q", "origin", "HEAD:main");
	const dead = cutDir("broke-its-canary");
	editSettings(dead, breakCanaryPath);

	const r = run(main, "launch-dir", "--into", dead, "/implement 4752");

	expect(r.status).toBe(1);
	expect(r.stdout).toBe("");
	expect(r.stderr).toContain("self-plugin-canray.sh");
	expect(r.stderr).toContain(
		`\`git -C ${dead} checkout origin/main -- .claude/settings.json\``,
	);
	git(dead, "checkout", "origin/main", "--", ".claude/settings.json");
	const restored = run(main, "launch-dir", "--into", dead, "/implement 4752");
	expect(restored.status, restored.stderr).toBe(0);
	expect(restored.stdout).toBe(`${dead}\n`);
});

it("refuses a launch --into a directory that is no session worktree, naming the directory (#4385)", () => {
	for (const into of [main, path.join(tmp, "elsewhere")]) {
		const r = run(main, "launch-dir", "--into", into, "/implement 4385");

		expect(r.status).toBe(1);
		expect(r.stderr).toContain(`${into} is no session worktree of ${main}`);
	}
});

it("cuts from inside a linked worktree into the main checkout's worktrees folder", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	fs.mkdirSync(path.join(worktree("one"), "sub"));

	const r = run(path.join(worktree("one"), "sub"), "cut", "two");

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).toBe(`${worktree("two")}\n`);
	expect(storeOf("two")).toBe(storeOf("one"));
});

it("shares one store between cuts with the same lockfile, and builds a second for a differing one", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	expect(run(main, "cut", "two").status).toBe(0);

	expect(storeOf("one")).toBe(storeOf("two"));
	expect(readInstalls()).toHaveLength(1);

	landOnOrigin({ "package-lock.json": "lock-2\n" });
	expect(run(main, "cut", "three").status).toBe(0);

	expect(storeOf("three")).not.toBe(storeOf("one"));
	expect(fs.readFileSync(path.join(storeOf("three"), "lock"), "utf8")).toBe(
		"lock-2\n",
	);
	expect(readInstalls()).toHaveLength(2);
});

it("warms the store for origin/main's lockfile, so a no-build launch then cuts with no install of its own (#4318)", () => {
	landOnOrigin({ "package-lock.json": "lock-3\n" });

	const warmed = run(main, "warm");
	const again = run(main, "warm");
	const launched = run(main, "launch-dir", "--no-build", "/implement 4318");

	expect(warmed.status, warmed.stderr).toBe(0);
	expect(again.status, again.stderr).toBe(0);
	expect(launched.status, launched.stderr).toBe(0);
	const dir = launched.stdout.trim();
	const store = path.dirname(fs.realpathSync(path.join(dir, "node_modules")));
	expect(warmed.stderr).toBe(
		`session checkout: origin/main's lockfile uses ${store}, built now\n`,
	);
	expect(
		fs.readFileSync(path.join(store, "node_modules", "lock"), "utf8"),
	).toBe("lock-3\n");
	expect(readInstalls()).toHaveLength(1);
});

it("keeps a loop-launched warm pass silent while its store stands, still printing a build (#7438)", () => {
	landOnOrigin({ "package-lock.json": "lock-3\n" });

	const built = run(main, "warm", "--changes-only");
	const standing = run(main, "warm", "--changes-only");
	const manual = run(main, "warm");

	expect(built.status, built.stderr).toBe(0);
	expect(built.stderr).toMatch(
		/^session checkout: origin\/main's lockfile uses \S+, built now\n$/,
	);
	expect(standing.status, standing.stderr).toBe(0);
	expect(standing.stderr).toBe("");
	expect(manual.stderr).toMatch(
		/^session checkout: origin\/main's lockfile uses \S+\n$/,
	);
});

it("refuses a no-build launch that meets no store at once, naming the warm route, with no install and no worktree left (#4318)", () => {
	const r = run(main, "launch-dir", "--no-build", "/implement 4318");

	expect(r.status).toBe(1);
	expect(r.stdout).toBe("");
	expect(r.stderr).toMatch(
		new RegExp(
			`^session checkout: no dependency store stands for this lockfile yet \\([0-9a-f]{16}\\), and this cut builds none; the refill tick's warm pass \\(\`node ${checkoutRe()} warm\`\\) builds it, and the next tick launches this member\n$`,
		),
	);
	expect(readInstalls()).toEqual([]);
	expect(listWorktrees()).toEqual([]);
});
