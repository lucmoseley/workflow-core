// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { renderOutcome } from "./lib/level-main.js";
import { freshLevelSandbox, git, HOUR } from "./lib/level-main-testkit.ts";

const lv = freshLevelSandbox();
const { sb, landOnMain, pass } = lv;

it("refuses a fast-forward over edits, naming each blocking file with its age and last writer", () => {
	const before = git(sb.main, "rev-parse", "HEAD");
	landOnMain({
		"hook.js": "v2\n",
		"fresh.js": "new\n",
		"gone.js": "y\n",
		"staged.js": "y\n",
		"dir/inner.js": "z\n",
		"free.js": "x\n",
	});
	const now = Date.now();
	fs.writeFileSync(path.join(sb.main, "hook.js"), "half-written\n");
	const old = (now - 3 * HOUR) / 1000;
	fs.utimesSync(path.join(sb.main, "hook.js"), old, old);
	fs.writeFileSync(path.join(sb.main, "fresh.js"), "untracked clash\n");
	fs.rmSync(path.join(sb.main, "gone.js"));
	fs.writeFileSync(path.join(sb.main, "staged.js"), "staged\n");
	git(sb.main, "add", "staged.js");
	fs.writeFileSync(
		path.join(sb.main, "dir"),
		"a file where a directory lands\n",
	);
	fs.writeFileSync(path.join(sb.main, "elsewhere.txt"), "no clash\n");

	const o = pass({
		now,
		lastWriter: (rel) =>
			rel === "hook.js" ? { sessionId: "sess-a", at: now - 2 * HOUR } : null,
	});

	expect(o.status).toBe("blocked");
	expect(git(sb.main, "rev-parse", "HEAD")).toBe(before);
	expect(fs.readFileSync(path.join(sb.main, "hook.js"), "utf8")).toBe(
		"half-written\n",
	);
	const lines = renderOutcome(o, now);
	expect(lines[0]).toContain("refused: 5 edit(s)");
	expect(lines[0]).toContain("move each to its session's own worktree");
	const unknown = "last writer unknown — no surviving write ledger names it";
	expect(lines.slice(1)).toEqual([
		expect.stringMatching(new RegExp(`^ {2}dir — 0m old; ${unknown}$`)),
		expect.stringMatching(new RegExp(`^ {2}fresh\\.js — 0m old; ${unknown}$`)),
		`  gone.js — deleted; ${unknown}`,
		"  hook.js — 3h old; last writer session sess-a, ledger written 2h ago",
		expect.stringMatching(new RegExp(`^ {2}staged\\.js — 0m old; ${unknown}$`)),
	]);
});

it.each([
	["drops a line HEAD holds", "row-b\n"],
	["adds a line more times than origin/main holds it", "v1\nrow-b\nrow-b\n"],
	["adds a line origin/main lacks", "v1\nrow-b\nrow-z\n"],
	["adds a line above HEAD's last", "row-b\nv1\n"],
])("keeps refusing an edit that %s (#7010)", (_why, text) => {
	const before = git(sb.main, "rev-parse", "HEAD");
	landOnMain({ "hook.js": "v1\nrow-a\nrow-b\n" });
	fs.writeFileSync(path.join(sb.main, "hook.js"), text);

	const o = pass();

	expect(o).toMatchObject({ status: "blocked", discarded: [] });
	expect(git(sb.main, "rev-parse", "HEAD")).toBe(before);
	expect(fs.readFileSync(path.join(sb.main, "hook.js"), "utf8")).toBe(text);
});

it("keeps refusing over an edit origin/main never held, discarding not even the landed one beside it (#5808)", () => {
	const before = git(sb.main, "rev-parse", "HEAD");
	landOnMain({ "hook.js": "v2\n", "staged.js": "y\n" });
	fs.writeFileSync(path.join(sb.main, "hook.js"), "v2-and-more\n");
	fs.writeFileSync(path.join(sb.main, "staged.js"), "y\n");

	const o = pass();

	expect(o).toMatchObject({
		status: "blocked",
		blockers: [{ path: "hook.js" }],
	});
	expect(o.discarded).toEqual([]);
	expect(git(sb.main, "rev-parse", "HEAD")).toBe(before);
	expect(fs.readFileSync(path.join(sb.main, "hook.js"), "utf8")).toBe(
		"v2-and-more\n",
	);
	expect(git(sb.main, "status", "--porcelain", "-uall")).toBe(
		"M hook.js\n M staged.js",
	);
});

it("keeps refusing where the index holds a version of its own beside a landed working copy (#5808)", () => {
	landOnMain({ "hook.js": "v2\n" });
	fs.writeFileSync(path.join(sb.main, "hook.js"), "staged only\n");
	git(sb.main, "add", "hook.js");
	fs.writeFileSync(path.join(sb.main, "hook.js"), "v2\n");

	const o = pass();

	expect(o).toMatchObject({ status: "blocked", discarded: [] });
	expect(git(sb.main, "show", ":hook.js")).toBe("staged only");
});

it("fast-forwards past edits on paths origin/main does not change", () => {
	const green = landOnMain({ "hook.js": "v2\n" });
	fs.writeFileSync(path.join(sb.main, "package.json"), '{"edited":true}\n');

	expect(pass()).toMatchObject({ status: "forwarded", head: green });
	expect(fs.readFileSync(path.join(sb.main, "package.json"), "utf8")).toBe(
		'{"edited":true}\n',
	);
});
