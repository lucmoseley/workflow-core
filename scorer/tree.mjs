import fs from "node:fs";
import path from "node:path";
import { ITEMS } from "../runner/home.mjs";
import { copyItem, readItem } from "../runner/item.mjs";
import children from "../scripts/lib/child-spawn.js";
import { isUnder } from "../scripts/lib/is-under.mts";

export const git = (args, options) =>
	children.spawnOrThrow("git", args, { maxBuffer: 1 << 30, ...options });

export const gitIn = (tree, ...args) =>
	git(["-C", tree, "-c", "core.hooksPath=/dev/null", ...args], {
		encoding: "utf8",
	});

export function listFiles(tree, rel = "") {
	return fs
		.readdirSync(path.join(tree, rel), { withFileTypes: true })
		.filter((e) => ![".git", "node_modules", "__pycache__"].includes(e.name))
		.flatMap((e) => {
			const at = path.join(rel, e.name);
			return e.isDirectory() ? listFiles(tree, at) : [at];
		});
}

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

export function buildStart(item, dir) {
	fs.rmSync(dir, { recursive: true, force: true });
	copyItem(item, dir);
	return path.join(dir, "work");
}

export function applyPatch(tree, patch) {
	if (patch.length === 0) return;
	git(["-C", tree, "apply", "--whitespace=nowarn", "-"], { input: patch });
}

export function buildFix(item, dir) {
	const tree = buildStart(item, dir);
	for (const sha of item.fix) {
		const files = git(
			["-C", item.repo, "diff", "--name-only", `${sha}^`, sha],
			{
				encoding: "utf8",
			},
		)
			.split("\n")
			.filter((f) => f && (!item.fixPaths || isUnder(f, item.fixPaths)));
		applyPatch(
			tree,
			git([
				"-C",
				item.repo,
				"diff",
				"--binary",
				`${sha}^`,
				sha,
				"--",
				...files,
			]),
		);
	}
	return tree;
}

export function plantEdits(tree, name, edits) {
	for (const { file, append, find, put } of edits) {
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
}

export function buildFault(item, name, dir) {
	const fault = item.faults[name];
	const tree =
		fault.onto === "fix" ? buildFix(item, dir) : buildStart(item, dir);
	plantEdits(tree, name, fault.edits);
	return tree;
}
