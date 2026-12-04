import cp from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { main } from "../run-vitest.js";
import {
	defineTemplate,
	mkDirOutsideRepo,
	mkScratchDir,
} from "./git-fixture.ts";
import { gitIn, gitTrimmedIn } from "./repo-tree-testkit.ts";
import {
	dirs,
	fakeChild,
	fakeFs,
	repoTemplate,
	repoWithDepsTemplate,
	sink,
} from "./run-vitest-testkit.ts";

export function ownRange(dir: string) {
	const commit = (f: string, text: string) => {
		fs.writeFileSync(path.join(dir, f), text);
		gitIn(dir, "add", f);
		gitIn(dir, "commit", "-qm", f);
		return gitTrimmedIn(dir, "rev-parse", "HEAD");
	};
	gitIn(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
	const base = gitTrimmedIn(dir, "rev-parse", "HEAD");
	const mine = commit("mine.js", "1\n");
	const theirs = commit("theirs.js", "1\n");
	const loose = commit("loose.js", "1\n");
	return { base, mine, theirs, loose };
}

const ranges: Record<string, ReturnType<typeof ownRange>> = {};
const ownRangeTemplate = defineTemplate({
	plain: (at) => {
		repoTemplate.instantiate(at);
		ranges.plain = ownRange(at);
	},
	deps: (at) => {
		repoWithDepsTemplate.instantiate(at);
		ranges.deps = ownRange(path.join(at, "repo"));
	},
});

export function withOwnRange(variant: "plain" | "deps") {
	const at =
		variant === "plain"
			? mkDirOutsideRepo("runvitest-")
			: mkScratchDir("runvitest-deps-");
	dirs.push(at);
	ownRangeTemplate.instantiate(at, variant);
	const dir = variant === "plain" ? at : path.join(at, "repo");
	return { dir, r: ranges[variant] };
}

export const buildCommitLedgerOf = (
	ledgers: Record<string, string[] | null>,
) => ({
	ledgerRoot: () => "/main",
	readCommitsBy: (id: string) => (id in ledgers ? ledgers[id] : []),
	readOwnersOf: (commits: string[]) =>
		new Map(
			Object.entries(ledgers).flatMap(([id, shas]) =>
				(shas ?? []).filter((s) => commits.includes(s)).map((s) => [s, id]),
			),
		),
});

const cwdOf = (opts: object): string => {
	if (!("cwd" in opts) || typeof opts.cwd !== "string")
		throw new Error("execFn: a list call names no cwd");
	return opts.cwd;
};

export const execFn = (file: string, args: string[], opts: object) => {
	if (args[0] !== "list") return cp.execFileSync(file, args, opts);
	const cwd = cwdOf(opts);
	const argAfter = (flag: string) => {
		const at = args.indexOf(flag);
		const value = at === -1 ? undefined : args[at + 1];
		if (value === undefined) throw new Error(`execFn: ${flag} has no value`);
		return value;
	};
	const asked: string[] = args.includes("--changed")
		? gitIn(
				cwd,
				"diff",
				"--name-only",
				argAfter("--changed").startsWith("--") ? "HEAD" : argAfter("--changed"),
			)
				.split("\n")
				.filter(Boolean)
		: JSON.parse(
				(/related: (\[[^\]]*\])/.exec(
					fs.readFileSync(argAfter("--config"), "utf8"),
				) ?? [])[1] ?? "[]",
			).map((p: string) => path.relative(cwd, p));
	return `${asked
		.filter((p) => p.endsWith(".js"))
		.map((p) => p.replace(/\.js$/, ".test.js"))
		.join("\n")}\n`;
};

export async function runSeeing(
	dir: string,
	argv: string[],
	extra: Record<string, unknown>,
) {
	const seen = { args: [] as string[], env: {} as Record<string, string> };
	const out = sink();
	const code = await main(argv, {
		root: dir,
		execFn,
		loadEdges: () => ({}),
		renderEdges: () => ({}),
		out,
		err: sink(),
		fs: fakeFs(),
		spawnFn: (
			_bin: string,
			a: string[],
			opts: { env: Record<string, string> },
		) => {
			seen.args = a;
			seen.env = opts.env;
			return fakeChild({ code: 0 });
		},
		...extra,
	});
	return { code, ...seen, out: out.text.join("") };
}
