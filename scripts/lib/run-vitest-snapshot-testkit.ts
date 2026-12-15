import cp, { type ExecFileSyncOptions } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { vi } from "vitest";
import { main } from "../run-vitest.js";
import { gitIn } from "./repo-tree-testkit.ts";
import {
	buildLedgerOf,
	buildLiveLock,
	fakeChild,
	fakeFs,
	repoWithDeps,
	sink,
} from "./run-vitest-testkit.ts";
import { endOfRunTreeIdentity } from "./tree-drift.js";

export const HEAD_TEXT = "committed\n";
const SHARED_LINKS = new Set(["node_modules"]);

export function dirtyCheckout({ linked = false } = {}) {
	const checkout = repoWithDeps();
	const files = ["mine.txt", "gone.txt", "held.txt", "orphan.txt"];
	for (const f of files) fs.writeFileSync(path.join(checkout, f), HEAD_TEXT);
	gitIn(checkout, "add", ...files);
	gitIn(checkout, "commit", "-q", "-m", "four files");
	fs.appendFileSync(
		path.join(checkout, ".git", "info", "exclude"),
		"node_modules\n",
	);
	const dir = linked ? linkedWorktreeOf(checkout) : checkout;
	fs.writeFileSync(path.join(dir, "mine.txt"), "mine\n");
	fs.rmSync(path.join(dir, "gone.txt"));
	fs.writeFileSync(path.join(dir, "brand-new.test.ts"), "//\n");
	fs.writeFileSync(path.join(dir, "held.txt"), "neighbour\n");
	fs.writeFileSync(path.join(dir, "orphan.txt"), "orphan\n");
	return dir;
}

function linkedWorktreeOf(checkout: string) {
	const wt = path.join(path.dirname(checkout), "session-wt");
	gitIn(checkout, "worktree", "add", "-q", "--detach", wt);
	fs.symlinkSync(
		path.join(checkout, "node_modules"),
		path.join(wt, "node_modules"),
	);
	return wt;
}

export const ledger = (dir: string) =>
	buildLedgerOf(
		["mine.txt", "gone.txt", "brand-new.test.ts", "held.txt"],
		[buildLiveLock("held.txt", { sessionId: "neighbour", tree: dir })],
	);

export const execFn = (
	file: string,
	args: string[],
	opts: ExecFileSyncOptions,
) => {
	if (args[0] === "rev-parse" && args.includes("origin/main"))
		throw new Error("unknown revision or path");
	if (args[0] === "list") return "brand-new.test.ts\n";
	return cp.execFileSync(file, args, opts);
};

export async function runSeeing(
	dir: string,
	argv: string[],
	extra: Record<string, unknown>,
) {
	const seen = {
		cwd: "",
		env: {} as Record<string, string>,
		status: [] as string[],
		read: (() => null) as (f: string) => string | null,
		tree: null as string | null,
	};
	const config = path.join(path.dirname(dir), "config");
	fs.mkdirSync(config, { recursive: true });
	vi.stubEnv("CLAUDE_CONFIG_DIR", config);
	const out = sink();
	const err = sink();
	const code = await main(argv, {
		root: dir,
		ledger: ledger(dir),
		execFn,
		loadEdges: () => ({}),
		renderEdges: () => ({}),
		out,
		err,
		fs: fakeFs(),
		spawnFn: (
			_bin: string,
			_a: string[],
			opts: { cwd: string; env: Record<string, string> },
		) => {
			seen.cwd = opts.cwd;
			seen.env = opts.env;
			seen.status = gitIn(opts.cwd, "status", "--porcelain", "-uall")
				.split("\n")
				.filter(Boolean)
				.map((line) => line.slice(3))
				.filter((p) => !SHARED_LINKS.has(p))
				.sort();
			const contents = new Map(
				["mine.txt", "gone.txt", "held.txt", "orphan.txt"].map((f) => {
					const p = path.join(opts.cwd, f);
					return [f, fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null];
				}),
			);
			seen.read = (f) => contents.get(f) ?? null;
			seen.tree = endOfRunTreeIdentity(opts.cwd);
			return fakeChild({ code: 0 });
		},
		...extra,
	});
	return { code, seen, out: out.text.join(""), err: err.text.join("") };
}

export const buildReaders = () => ({
	"mine.txt": ["mine.test.ts"],
	"held.txt": ["held.test.ts"],
	"orphan.txt": ["orphan.test.ts"],
});
