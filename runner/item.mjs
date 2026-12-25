import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import children from "../scripts/lib/child-spawn.js";
import { isUnder } from "../scripts/lib/is-under.mts";
import { ITEMS, openModes } from "./home.mjs";
import { WORK } from "./wall.mjs";

const RULE_NAMES = new Set([
	".claude",
	"CLAUDE.md",
	"CLAUDE.local.md",
	"AGENTS.md",
	".mcp.json",
]);

const CLEAN_GIT = {
	PATH: process.env.PATH ?? "",
	HOME: "/nonexistent",
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_AUTHOR_NAME: "trial",
	GIT_AUTHOR_EMAIL: "trial@localhost",
	GIT_COMMITTER_NAME: "trial",
	GIT_COMMITTER_EMAIL: "trial@localhost",
	GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
	GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
};

const GIT_TIMEOUT_MS = 300_000; // guess, #8482

const git = (args, { env = {}, encoding = "utf8" } = {}) =>
	children.spawnOrThrow("git", args, {
		env: { ...CLEAN_GIT, ...env },
		maxBuffer: 1 << 30,
		timeout: GIT_TIMEOUT_MS,
		encoding,
	});

const fromHome = (p) => p.replace(/^~(?=\/)/, os.homedir());

export function readItem(n) {
	const dir = path.join(ITEMS, String(n));
	const item = JSON.parse(fs.readFileSync(path.join(dir, "item.json"), "utf8"));
	const task = fs.readFileSync(path.join(dir, "task.md"), "utf8");
	if (task.split("{{ASK}}").length !== 2)
		throw new Error(`items/${n}/task.md must hold {{ASK}} exactly once`);
	if (!(item.memoryMb > 0))
		throw new Error(`items/${n}/item.json must hold memoryMb`);
	const repo = fromHome(item.repo.includes("/") ? item.repo : `~/${item.repo}`);
	const mounts = (item.mounts ?? []).map((m) => {
		const from = fs.realpathSync(fromHome(m));
		if (path.basename(from) === "node_modules")
			return { from, to: `${WORK}/node_modules` };
		if (from === fromHome("~/.cache/ms-playwright")) return { from, to: from };
		throw new Error(
			`items/${n}: only node_modules and the browser cache may be mounted, not ${m}`,
		);
	});
	const given = path.join(dir, "give");
	return {
		n: String(n),
		give: fs.existsSync(given) ? given : null,
		repo,
		sha: item.sha,
		keep: (item.keep ?? []).map((k) => k.replace(/\/$/, "")),
		drop: item.drop ?? [],
		env: Object.fromEntries(
			Object.entries(item.env ?? {}).map(([k, v]) => [k, fromHome(v)]),
		),
		memoryMb: item.memoryMb,
		mounts,
		task,
	};
}

function strip(root, keep, rel = "") {
	for (const e of fs.readdirSync(path.join(root, rel), {
		withFileTypes: true,
	})) {
		const at = path.join(rel, e.name);
		const inRules = at.split(path.sep).some((part) => RULE_NAMES.has(part));
		if (e.isDirectory()) {
			strip(root, keep, at);
			if (inRules && fs.readdirSync(path.join(root, at)).length === 0)
				fs.rmdirSync(path.join(root, at));
		} else if (inRules && !isUnder(at, keep)) fs.rmSync(path.join(root, at));
	}
}

export function give(from, to) {
	if (!fs.lstatSync(to, { throwIfNoEntry: false })?.isDirectory()) {
		fs.rmSync(to, { force: true });
		fs.mkdirSync(to);
	}
	for (const name of fs.readdirSync(from)) {
		const [a, b] = [path.join(from, name), path.join(to, name)];
		if (fs.lstatSync(b, { throwIfNoEntry: false })?.isSymbolicLink())
			fs.rmSync(b);
		if (fs.statSync(a).isDirectory()) give(a, b);
		else fs.writeFileSync(b, fs.readFileSync(a));
	}
}

export function copyItem(item, dir) {
	const work = path.join(dir, "work");
	fs.mkdirSync(work, { recursive: true });
	const env = { GIT_INDEX_FILE: path.join(dir, "index") };
	git(["-C", item.repo, "read-tree", item.sha], { env });
	git(["-C", item.repo, "checkout-index", "--all", `--prefix=${work}/`], {
		env,
	});
	fs.rmSync(env.GIT_INDEX_FILE);
	strip(work, item.keep);
	for (const d of item.drop)
		fs.rmSync(path.join(work, d), { recursive: true, force: true });
	if (item.give) give(item.give, work);
	git(["-C", work, "init", "--quiet", "--initial-branch=main"]);
	fs.appendFileSync(path.join(work, ".git/info/exclude"), "/node_modules\n");
	git(["-C", work, "add", "--all", "--force"]);
	git(["-C", work, "commit", "--quiet", "--no-verify", "--message=Start"]);
	fs.cpSync(path.join(work, ".git"), path.join(dir, "base.git"), {
		recursive: true,
	});
}

export function stagePatch(patch, dir) {
	if (patch.length === 0) return;
	children.spawnOrThrow(
		"git",
		[
			"-C",
			path.join(dir, "work"),
			"apply",
			"--index",
			"--whitespace=nowarn",
			"-",
		],
		{
			env: CLEAN_GIT,
			input: Buffer.from(patch, "latin1"),
			timeout: GIT_TIMEOUT_MS,
		},
	);
}

function listInnerRepos(dir) {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
		const at = path.join(dir, e.name);
		if (e.name === ".git") return [at];
		return e.isDirectory() ? listInnerRepos(at) : [];
	});
}

function withInnerReposAside(dir, act) {
	const work = path.join(dir, "work");
	const aside = path.join(dir, "aside");
	fs.mkdirSync(aside, { recursive: true });
	const moves = listInnerRepos(work)
		.filter((at) => at !== path.join(work, ".git"))
		.map((at, i) => [at, path.join(aside, String(i))]);
	for (const [at, to] of moves) fs.renameSync(at, to);
	try {
		return act();
	} finally {
		for (const [at, to] of moves) fs.renameSync(to, at);
	}
}

export function readPatch(dir) {
	const base = [
		`--git-dir=${dir}/base.git`,
		`--work-tree=${dir}/work`,
		"-c",
		"core.bare=false",
	];
	openModes(path.join(dir, "work"));
	withInnerReposAside(dir, () => git([...base, "add", "--all"]));
	const patch = git(
		[
			...base,
			"diff",
			"--cached",
			"--binary",
			"--no-ext-diff",
			"--no-textconv",
			"HEAD",
		],
		{ encoding: "latin1" },
	);
	const ignored = git([
		...base,
		"ls-files",
		"--others",
		"--ignored",
		"--exclude-standard",
		"--directory",
	])
		.split("\n")
		.filter((f) => f && f !== "node_modules/");
	return { patch, ignored };
}
