// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { setCutOver } from "./lib/git-fixture.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { renderOutcome } from "./lib/level-main.js";
import { commitIn, freshLevelSandbox, git } from "./lib/level-main-testkit.ts";

const lv = freshLevelSandbox();
const { sb, landOnMain, installs, pass, run } = lv;

it("refuses where main carries a commit of its own, naming it and the way out", () => {
	const own = commitIn(sb.main, { "local.txt": "mine\n" }, "local only");
	landOnMain({ "hook.js": "v2\n" });

	const r = run(sb.main);

	expect(r.status).toBe(1);
	expect(r.stderr).toContain(
		"main carries 1 commit(s) on neither origin/main nor a queue ref",
	);
	expect(r.stderr).toContain("land them from a session worktree");
	expect(r.stderr).toContain(own.slice(0, 9));
	expect(git(sb.main, "rev-parse", "HEAD")).toBe(own);
	expect(installs()).toEqual([]);
});

it("waits where main's own commits are all on a queue ref, for the lander to take them", () => {
	commitIn(sb.main, { "local.txt": "mine\n" }, "local only");
	git(sb.main, "push", "-q", "origin", "HEAD:refs/heads/queue/cutover");
	git(sb.main, "fetch", "-q", "origin");

	const r = run(sb.main);

	expect(r.status).toBe(1);
	expect(r.stderr).toContain(
		"waiting: main carries 1 commit(s) not yet on origin/main, all on a queue ref",
	);
});

it("refuses a main checkout not yet cut over, its main tracking landing (#4248)", () => {
	const before = git(sb.main, "rev-parse", "HEAD");
	landOnMain({ "hook.js": "v2\n" });
	setCutOver(sb.main, false);

	const r = run(sb.main);

	expect(r.status).toBe(1);
	expect(r.stderr).toContain("has not been cut over");
	expect(r.stderr).toContain("cutover-main-checkout.js");
	expect(git(sb.main, "rev-parse", "HEAD")).toBe(before);
	expect(run(sb.main, "--quiet").stderr).toBe("");
});

it("prints nothing under --quiet where main was already level", () => {
	const r = run(sb.main, "--quiet");
	expect(r.status).toBe(0);
	expect(r.stderr).toBe("");
	landOnMain({ "hook.js": "v2\n" });
	expect(run(sb.main, "--quiet").stderr).toContain("main fast-forwarded");
});

it("refuses where the main checkout is off main", () => {
	landOnMain({ "hook.js": "v2\n" });
	git(sb.main, "checkout", "-q", "--detach");

	const o = pass();

	expect(o).toMatchObject({ status: "off-branch", branch: null });
	expect(renderOutcome(o, Date.now())[0]).toContain(
		"on a detached HEAD, not main, so main was not moved — switch it back to main",
	);
});

it("reports git's own refusal where the fast-forward fails for a reason no edit explains", () => {
	const before = git(sb.main, "rev-parse", "HEAD");
	landOnMain({ "hook.js": "v2\n" });
	fs.writeFileSync(path.join(sb.main, ".git", "index.lock"), "");

	const o = pass();

	expect(o.status).toBe("refused");
	expect(renderOutcome(o, Date.now())[0]).toMatch(
		/^refused: git would not fast-forward .* — clear what git names, .*index\.lock/,
	);
	expect(git(sb.main, "rev-parse", "HEAD")).toBe(before);
});

it("does nothing while another pass holds the lock, and sweeps what a killed pass left", () => {
	landOnMain({ "hook.js": "v2\n" });
	const before = git(sb.main, "rev-parse", "HEAD");
	sb.sleeper = keptSpawn("concurrent").spawn(
		process.execPath,
		["-e", "setTimeout(() => {}, 60000)", "level-main.js"],
		{ stdio: "ignore" },
	);
	const pidfile = path.join(sb.main, ".git", "wfc-level.pid");
	fs.writeFileSync(pidfile, `${sb.sleeper.pid}\n`);
	const leftover = path.join(sb.main, ".git", "wfc-level", "install");
	fs.mkdirSync(leftover, { recursive: true });

	const busy = pass();

	expect(busy).toMatchObject({ status: "busy", holder: sb.sleeper.pid });
	expect(renderOutcome(busy, Date.now())[0]).toContain(
		`another levelling pass (pid ${sb.sleeper.pid}) holds the lock`,
	);
	expect(git(sb.main, "rev-parse", "HEAD")).toBe(before);
	expect(fs.existsSync(leftover)).toBe(true);

	sb.sleeper.kill();
	sb.sleeper = null;
	fs.writeFileSync(pidfile, "999999999\n");
	expect(pass()).toMatchObject({ status: "forwarded" });
	expect(fs.existsSync(leftover)).toBe(false);
	expect(fs.existsSync(pidfile)).toBe(false);
});

it("refuses a stray argument, and a directory no main checkout holds", () => {
	const outside = fs.mkdtempSync(path.join(sb.tmp, "bare-dir-"));

	expect(run(sb.main, "extra").status).toBe(2);
	const r = run(outside);
	expect(r.status).toBe(1);
	expect(r.stderr).toContain("no main checkout holds this directory");
});
