import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { defineTemplate, type TemplateHandle } from "./git-fixture.ts";
import {
	ANCHORS,
	commitInto,
	dropOwnDigests,
	perCaseRoots,
	reviewIn,
	run,
	TWO_GUARDS,
} from "./guard-registry-testkit.ts";
import { keptSpawn } from "./kept-spawn.js";

export const { build, committedRepo, mint } = perCaseRoots(
	"guard-registry-landing-",
);

export const CLAIMS = {
	CLAUDE_CODE_SESSION_ID: "self-session",
	WFC_ANCHOR_LOCKS: "[]",
};

const gateRepo = defineTemplate(
	(root) =>
		commitInto(root, TWO_GUARDS, (r) => {
			reviewIn(r, [], CLAIMS);
			fs.copyFileSync(
				path.join(__dirname, "..", "landing-registry-gate.js"),
				path.join(r, "scripts", "landing-registry-gate.js"),
			);
		}),
	{ outsideRepo: true },
);

export const sourcesDeny = '#!/bin/sh\nsource "$(dirname "$0")/lib/deny.sh"\n';
const SharedLib: typeof TWO_GUARDS = {
	...TWO_GUARDS,
	files: {
		...TWO_GUARDS.files,
		"scripts/guard-amend.sh": `${sourcesDeny}exit 2\n`,
	},
};

const twoGuardsRepo = defineTemplate(
	(root) => commitInto(root, TWO_GUARDS, (r) => reviewIn(r)),
	{ outsideRepo: true },
);
export const sharedLibRepo = defineTemplate(
	(root) => commitInto(root, SharedLib, (r) => reviewIn(r)),
	{ outsideRepo: true },
);

export function anchoredRepo(template: TemplateHandle = twoGuardsRepo) {
	const root = template.instantiate(mint("repo-"));
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: root, encoding: "utf8" });
	const commit = (rel: string, body: string | null, also: string[] = []) => {
		if (body === null) fs.rmSync(path.join(root, rel));
		else fs.writeFileSync(path.join(root, rel), body);
		git("add", "-A", "--", rel, ...also);
		git("commit", "-qm", `change ${rel}`, "--", rel, ...also);
	};
	return { root, git, commit };
}

export const touched = (root: string) =>
	run(root, ["--touched-by", "HEAD", "--root", root]);

export const mergeLibraryFromSide = ({ oneDigest }: { oneDigest: boolean }) => {
	const { root, git, commit } = anchoredRepo();
	if (oneDigest) {
		dropOwnDigests(root);
		git("commit", "-qm", "rows in the one-digest form", "--", ANCHORS);
	}
	git("checkout", "-qb", "side");
	commit("scripts/lib/deny.sh", "deny() { exit 0; }\n");
	git("checkout", "-q", "-");
	fs.mkdirSync(path.join(root, "docs"), { recursive: true });
	commit("docs/note.md", "unrelated\n");
	git("merge", "--no-ff", "-qm", "merge side", "side");
	return touched(root);
};

export function gateClone() {
	const root = gateRepo.instantiate(mint("repo-"));
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
	const commit = (files: Record<string, string>, msg: string) => {
		for (const [rel, body] of Object.entries(files))
			fs.writeFileSync(path.join(root, rel), body);
		git("add", "-A");
		git("commit", "-qm", msg);
		return git("rev-parse", "HEAD");
	};
	const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");
	return { root, git, commit, read };
}

export const pushOnto = (
	root: string,
	{ sha, tip }: { sha: string; tip: string },
	locks: unknown[] = [],
) => {
	execFileSync("git", ["update-ref", "refs/remotes/origin/main", tip], {
		cwd: root,
	});
	return keptSpawn("fd").spawnSync(
		"node",
		[path.join(root, "scripts", "landing-registry-gate.js")],
		{
			cwd: root,
			encoding: "utf8",
			input: `HEAD ${sha} refs/heads/queue/wt-a ${"0".repeat(40)}\n`,
			env: {
				...process.env,
				...CLAIMS,
				WFC_ANCHOR_LOCKS: JSON.stringify(locks),
				CLAUDE_PROJECT_DIR: root,
				WFC_RULES_DIR: "",
				WFC_RULES_FALLBACK_DIR: "",
				WFC_MODULES: "",
			},
		},
	);
};
export const preCommit = (root: string) =>
	run(root, ["--against", "HEAD"], { env: CLAIMS });

export const Zero = "0".repeat(40);

export function staleOnTip({ main = true } = {}) {
	const root = gateRepo.instantiate(mint("repo-"));
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
	const tip = git("rev-parse", "HEAD");
	if (main) git("update-ref", "refs/remotes/origin/main", tip);
	fs.writeFileSync(
		path.join(root, "scripts/guard-amend.sh"),
		"#!/bin/sh\nexit 1\n",
	);
	git("add", "-A");
	git("commit", "-qm", "stale");
	return { root, tip, sha: git("rev-parse", "HEAD") };
}

export const buildGateEnv = (
	root: string,
	inherited: Record<string, string> = {},
) => ({
	...process.env,
	...CLAIMS,
	CLAUDE_PROJECT_DIR: root,
	WFC_RULES_DIR: "",
	WFC_RULES_FALLBACK_DIR: "",
	WFC_MODULES: "",
	...inherited,
});

export const pushLine = (
	root: string,
	line: string,
	inherited: Record<string, string> = {},
) =>
	keptSpawn("fd").spawnSync(
		"node",
		[path.join(root, "scripts", "landing-registry-gate.js")],
		{
			cwd: root,
			encoding: "utf8",
			input: `${line}\n`,
			env: buildGateEnv(root, inherited),
		},
	);
