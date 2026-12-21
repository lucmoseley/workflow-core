// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { buildReport, renderOutcome } from "./lib/level-main.js";
import {
	commitIn,
	freshLevelSandbox,
	git,
	pruneFailed,
} from "./lib/level-main-testkit.ts";

const lv = freshLevelSandbox();
const { sb, landOnMain, installs, pass, run } = lv;

it("fast-forwards main to a freshly fetched origin/main, run from a session's worktree", () => {
	expect(pass()).toMatchObject({ status: "level", remoteError: null });

	const green = landOnMain({ "hook.js": "v2\n" });
	const r = run(sb.worktree);

	expect(r.status, r.stderr).toBe(0);
	expect(r.stderr).toMatch(/^levelling \S+\nmain fast-forwarded/m);
	expect(git(sb.main, "rev-parse", "HEAD")).toBe(green);
	expect(git(sb.main, "symbolic-ref", "--short", "HEAD")).toBe("main");
	expect(git(sb.worktree, "rev-parse", "HEAD")).not.toBe(green);
	expect(installs()).toEqual([]);
});

it("follows origin/main, never a queue ref", () => {
	const green = landOnMain({ "hook.js": "v2\n" });
	commitIn(sb.lander, { "hook.js": "v3-untested\n" }, "queued only");
	git(sb.lander, "push", "-q", "origin", "HEAD:queue/s1");

	expect(pass()).toMatchObject({ status: "forwarded", head: green });
	expect(git(sb.main, "rev-parse", "HEAD")).toBe(green);
});

it("prunes a branch deleted on origin, keeping every branch origin still holds (#7757)", () => {
	git(
		sb.lander,
		"push",
		"-q",
		"origin",
		"HEAD:refs/heads/queue/gone",
		"HEAD:refs/heads/queue/kept",
	);
	git(sb.main, "fetch", "-q", "origin");
	git(sb.lander, "push", "-q", "origin", ":refs/heads/queue/gone");

	expect(pass()).toMatchObject({ remoteError: null });
	const tracked = git(
		sb.main,
		"for-each-ref",
		"--format=%(refname)",
		"refs/remotes/origin/queue/",
	);
	expect(tracked).toBe("refs/remotes/origin/queue/kept");
});

it("reports a failed prune apart from the fetch (#7757)", () => {
	const lines = renderOutcome(pruneFailed, Date.now());

	expect(lines).toContain(
		"pruning origin's deleted branches failed, so they still resolve here at their old tips until a pass prunes them: fatal: unreachable",
	);
	expect(lines.join("\n")).not.toContain("fetching origin/main failed");
});

it("prunes nothing where the fetch fails (#7757)", () => {
	git(sb.lander, "push", "-q", "origin", "HEAD:refs/heads/queue/gone");
	git(sb.main, "fetch", "-q", "origin");
	git(sb.lander, "push", "-q", "origin", ":refs/heads/queue/gone");
	git(sb.main, "remote", "set-url", "origin", path.join(sb.tmp, "missing.git"));

	expect(pass().remoteError).toMatchObject({ step: "fetch" });
	expect(git(sb.main, "rev-parse", "origin/queue/gone")).toMatch(
		/^[0-9a-f]{40}$/,
	);
});

it("exits 1 on a failed prune alone (#7757)", () => {
	expect(
		buildReport(sb.main, pruneFailed, { now: Date.now(), quiet: true }).code,
	).toBe(1);
});

it("prunes every other gone branch past one whose delete fails, and reports that one (#7757)", () => {
	git(
		sb.lander,
		"push",
		"-q",
		"origin",
		"HEAD:refs/heads/queue/locked",
		"HEAD:refs/heads/queue/gone",
	);
	git(sb.main, "fetch", "-q", "origin");
	git(
		sb.lander,
		"push",
		"-q",
		"origin",
		":refs/heads/queue/locked",
		":refs/heads/queue/gone",
	);
	const lock = path.join(
		sb.main,
		".git",
		"refs",
		"remotes",
		"origin",
		"queue",
		"locked.lock",
	);
	fs.writeFileSync(lock, "");

	const o = pass();

	expect(o.remoteError).toMatchObject({ step: "prune" });
	expect(o.remoteError?.text).toContain("queue/locked");
	const tracked = git(
		sb.main,
		"for-each-ref",
		"--format=%(refname)",
		"refs/remotes/origin/queue/",
	);
	expect(tracked).toBe("refs/remotes/origin/queue/locked");
});

it("levels against the last fetched origin/main where the fetch fails, and says so", () => {
	const green = landOnMain({ "hook.js": "v2\n" });
	git(sb.main, "fetch", "-q", "origin");
	git(sb.main, "remote", "set-url", "origin", path.join(sb.tmp, "missing.git"));

	const r = run(sb.main);

	expect(r.status).toBe(1);
	expect(r.stderr).toContain("main fast-forwarded");
	expect(r.stderr).toContain("fetching origin/main failed");
	expect(git(sb.main, "rev-parse", "HEAD")).toBe(green);
});
