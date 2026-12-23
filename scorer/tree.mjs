// The versions of an item that are scored or proved: the start copy, and that copy with a patch,
// with the real fix, or with a planted fault.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ITEMS } from "../runner/home.mjs";
import { copyItem, readItem } from "../runner/item.mjs";

/** item.json, task.md and hidden/hidden.json together */
export function readAll(n) {
	const dir = path.join(ITEMS, String(n));
	const json = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
	return {
		...json("item.json"),
		...readItem(n),
		...json("hidden/hidden.json"),
		dir,
		hidden: path.join(dir, "hidden"),
	};
}

export function startTree(item, dir) {
	fs.rmSync(dir, { recursive: true, force: true });
	copyItem(item, dir);
	return path.join(dir, "work");
}

export function applyPatch(tree, patch) {
	if (patch.length === 0) return;
	execFileSync("git", ["-C", tree, "apply", "--whitespace=nowarn", "-"], {
		input: patch,
		maxBuffer: 1 << 30,
		stdio: ["pipe", "pipe", "pipe"],
	});
}

export function fixTree(item, dir) {
	const tree = startTree(item, dir);
	for (const sha of item.fix) {
		const files = execFileSync("git", [
			"-C",
			item.repo,
			"diff",
			"--name-only",
			`${sha}^`,
			sha,
		])
			.toString()
			.split("\n")
			.filter((f) => f && (item.fixPaths ?? [""]).some((p) => f.startsWith(p)));
		applyPatch(
			tree,
			execFileSync(
				"git",
				["-C", item.repo, "diff", "--binary", `${sha}^`, sha, "--", ...files],
				{ maxBuffer: 1 << 30 },
			),
		);
	}
	return tree;
}

export function faultTree(item, name, dir) {
	const fault = item.faults[name];
	const tree = fault.onto === "fix" ? fixTree(item, dir) : startTree(item, dir);
	for (const { file, append, find, put } of fault.edits) {
		const at = path.join(tree, file);
		const was = fs.readFileSync(at, "utf8");
		if (append === undefined && was.split(find).length !== 2)
			throw new Error(
				`${name}: ${file} holds the text to replace ${was.split(find).length - 1} times`,
			);
		fs.writeFileSync(
			at,
			append === undefined
				? was.replace(find, () => put)
				: `${was}\n${append}\n`,
		);
	}
	return tree;
}
