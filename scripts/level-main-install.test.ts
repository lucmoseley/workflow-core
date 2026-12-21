// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { freshLevelSandbox, git } from "./lib/level-main-testkit.ts";

const lv = freshLevelSandbox();
const { sb, landOnMain, installs, pass, run, builtLock } = lv;

it("rebuilds node_modules through npm when a fast-forward changes the lockfile, staging nothing in the work tree", () => {
	landOnMain({ "package-lock.json": "lock-2\n" });

	const r = run(sb.main);

	expect(r.status, r.stderr).toBe(0);
	expect(r.stderr).toContain("node_modules rebuilt");
	expect(installs()).toHaveLength(1);
	expect(builtLock()).toBe("lock-2\n");
	expect(git(sb.main, "status", "--porcelain", "-uall")).toBe("");
	expect(fs.existsSync(path.join(sb.main, ".git", "wfc-level"))).toBe(false);

	expect(run(sb.main).status).toBe(0);
	expect(installs()).toHaveLength(1);
});

it("keeps the old tree where npm fails, and retries on the next pass", () => {
	landOnMain({ "package-lock.json": "lock-2\n" });
	const good = fs.readFileSync(sb.npmStub, "utf8");
	fs.writeFileSync(sb.npmStub, "#!/bin/sh\nexit 7\n");

	const r = run(sb.main);

	expect(r.status).toBe(1);
	expect(r.stderr).toContain("npm ci exited 7");
	expect(r.stderr).toContain("the next pass retries it");
	expect(git(sb.main, "rev-parse", "HEAD")).toBe(
		git(sb.main, "rev-parse", "origin/main"),
	);
	expect(builtLock()).toBe("lock-1\n");

	fs.writeFileSync(sb.npmStub, good);
	expect(pass()).toMatchObject({
		status: "level",
		install: { installed: true },
	});
	expect(builtLock()).toBe("lock-2\n");
});

it("installs HEAD's lockfile, never an uncommitted edit of it", () => {
	fs.writeFileSync(path.join(sb.main, "package-lock.json"), "stray\n");

	expect(pass().install.installed).toBe(false);

	fs.rmSync(path.join(sb.main, "node_modules"), { recursive: true });
	expect(pass().install.installed).toBe(true);
	expect(builtLock()).toBe("lock-1\n");
});
