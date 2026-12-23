import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ITEMS } from "./home.mjs";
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

const git = (args, opts = {}) =>
	execFileSync("git", args, {
		env: { ...CLEAN_GIT, ...opts.env },
		maxBuffer: 1 << 30,
		stdio: ["ignore", "pipe", "inherit"],
	});

const fromHome = (p) => p.replace(/^~(?=\/)/, os.homedir());

export function readItem(n) {
	const dir = path.join(ITEMS, String(n));
	const item = JSON.parse(fs.readFileSync(path.join(dir, "item.json"), "utf8"));
	const task = fs.readFileSync(path.join(dir, "task.md"), "utf8");
	if (task.split("{{ASK}}").length !== 2)
		throw new Error(`items/${n}/task.md must hold {{ASK}} exactly once`);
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
	const give = path.join(dir, "give");
	return {
		n: String(n),
		give: fs.existsSync(give) ? give : null,
		repo,
		sha: item.sha,
		keep: item.keep ?? [],
		drop: item.drop ?? [],
		env: item.env ?? {},
		memoryMb: item.memoryMb ?? DEFAULT_MEMORY_MB,
		mounts,
		task,
	};
}

export const DEFAULT_MEMORY_MB = 2000; // measured, #8482: 678 MB at most over ten items' start code

const isKept = (rel, keep) =>
	keep.some((k) => rel === k || rel.startsWith(`${k.replace(/\/$/, "")}/`));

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
		} else if (inRules && !isKept(at, keep)) fs.rmSync(path.join(root, at));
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
	if (item.give) fs.cpSync(item.give, work, { recursive: true });
	git(["-C", work, "init", "--quiet", "--initial-branch=main"]);
	fs.appendFileSync(path.join(work, ".git/info/exclude"), "/node_modules\n");
	git(["-C", work, "add", "--all", "--force"]);
	git(["-C", work, "commit", "--quiet", "--no-verify", "--message=Start"]);
	fs.cpSync(path.join(work, ".git"), path.join(dir, "base.git"), {
		recursive: true,
	});
}

export function readPatch(dir) {
	const base = [
		`--git-dir=${dir}/base.git`,
		`--work-tree=${dir}/work`,
		"-c",
		"core.bare=false",
	];
	git([...base, "add", "--all"]);
	const patch = git([
		...base,
		"diff",
		"--cached",
		"--binary",
		"--no-ext-diff",
		"--no-textconv",
		"HEAD",
	]).toString("latin1");
	const ignored = git([
		...base,
		"ls-files",
		"--others",
		"--ignored",
		"--exclude-standard",
		"--directory",
	])
		.toString()
		.split("\n")
		.filter((f) => f && f !== "node_modules/");
	return { patch, ignored };
}
