// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { renderOutcome } from "./lib/level-main.js";
import { freshLevelSandbox, git } from "./lib/level-main-testkit.ts";

const lv = freshLevelSandbox();
const { sb, landOnMain, pass } = lv;

it("discards an edit already landed byte for byte on origin/main, then fast-forwards, naming the commit that holds it (#5808)", () => {
	const holds = landOnMain({ "hook.js": "v2\n", "fresh.js": "new\n" });
	const green = landOnMain({ "hook.js": "v3\n" });
	fs.writeFileSync(path.join(sb.main, "hook.js"), "v2\n");
	git(sb.main, "add", "hook.js");
	fs.writeFileSync(path.join(sb.main, "fresh.js"), "new\n");
	const blob = git(sb.main, "hash-object", "hook.js");
	const freshBlob = git(sb.main, "hash-object", "fresh.js");

	const o = pass();

	expect(o).toMatchObject({ status: "forwarded", head: green });
	expect(o.discarded).toEqual([
		{ path: "fresh.js", blob: freshBlob, commit: holds, held: "blob" },
		{ path: "hook.js", blob, commit: holds, held: "blob" },
	]);
	expect(git(sb.main, "status", "--porcelain", "-uall")).toBe("");
	expect(fs.readFileSync(path.join(sb.main, "hook.js"), "utf8")).toBe("v3\n");
	expect(renderOutcome(o, Date.now())).toContain(
		`discarded hook.js from the main checkout: its blob ${blob.slice(0, 9)} is the file at ${holds.slice(0, 9)} on origin/main, so nothing was lost`,
	);
});

it("discards an append-only edit whose every added line origin/main holds among rows of its own, then fast-forwards (#7010)", () => {
	const green = landOnMain({ "hook.js": "v1\nrow-a\nrow-b\nrow-c\n" });
	fs.writeFileSync(path.join(sb.main, "hook.js"), "v1\nrow-b\n");
	const blob = git(sb.main, "hash-object", "hook.js");

	const o = pass();

	expect(o).toMatchObject({ status: "forwarded", head: green });
	expect(o.discarded).toEqual([
		{ path: "hook.js", blob, commit: green, held: "appended" },
	]);
	expect(git(sb.main, "status", "--porcelain", "-uall")).toBe("");
	expect(renderOutcome(o, Date.now())).toContain(
		`discarded hook.js from the main checkout: every line it appended is in the file at ${green.slice(0, 9)} on origin/main, so nothing was lost`,
	);
});

it("discards an untracked file whose every line origin/main holds, then fast-forwards (#7010)", () => {
	const green = landOnMain({ "rows.jsonl": "row-a\nrow-b\n" });
	fs.writeFileSync(path.join(sb.main, "rows.jsonl"), "row-b\n");

	const o = pass();

	expect(o).toMatchObject({ status: "forwarded", head: green });
	expect(o.discarded).toMatchObject([
		{ path: "rows.jsonl", commit: green, held: "appended" },
	]);
	expect(git(sb.main, "status", "--porcelain", "-uall")).toBe("");
	expect(fs.readFileSync(path.join(sb.main, "rows.jsonl"), "utf8")).toBe(
		"row-a\nrow-b\n",
	);
});

it("discards a landed path named like a glob, and no path the glob would match (#5808)", () => {
	const green = landOnMain({ "h*.js": "star\n", "hook.js": "v2\n" });
	fs.writeFileSync(path.join(sb.main, "h*.js"), "star\n");
	git(sb.main, "add", "h*.js");

	const o = pass();

	expect(o).toMatchObject({ status: "forwarded", head: green });
	expect(o.discarded.map((d) => d.path)).toEqual(["h*.js"]);
	expect(git(sb.main, "status", "--porcelain", "-uall")).toBe("");
	expect(fs.readFileSync(path.join(sb.main, "hook.js"), "utf8")).toBe("v2\n");
});
