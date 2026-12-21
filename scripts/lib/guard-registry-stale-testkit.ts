import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { defineTemplate } from "./git-fixture.ts";
import {
	ANCHORS,
	commitInto,
	dropOwnDigests,
	type Fixture,
	hooksWiring,
	perCaseRoots,
	region,
	reviewIn,
	SELF_PLUGIN_HOOKS,
	SOURCES_DENY,
	TWO_GUARDS,
} from "./guard-registry-testkit.ts";

export const { build, committedRepo, mint } = perCaseRoots(
	"guard-registry-stale-",
);

export const GUARD_FIXTURE: Fixture = {
	claude: region(
		"- Stay on `main`. **Enforced** (#110): `scripts/guard-branch.sh` denies the checkout.",
	),
	files: {
		"scripts/guard-branch.sh": "#!/bin/sh\nexit 2\n",
		[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-branch.sh"),
	},
};

export function guardRepo(): string {
	return build(GUARD_FIXTURE);
}

export const twoGuards = defineTemplate((root) =>
	commitInto(root, {
		claude: region(
			"- One. **Enforced** (#1): `scripts/guard-a.sh`.",
			"- Two. **Enforced** (#2): `scripts/guard-b.sh`.",
		),
		files: {
			"scripts/guard-a.sh": "#!/bin/sh\nexit 0\n",
			"scripts/guard-b.sh": "#!/bin/sh\nexit 0\n",
			[SELF_PLUGIN_HOOKS]: hooksWiring(
				"scripts/guard-a.sh",
				"scripts/guard-b.sh",
			),
		},
	}),
);

export const SELF = "self-session";

export function buildEnv(locks: unknown[]): Record<string, string> {
	return {
		CLAUDE_CODE_SESSION_ID: SELF,
		WFC_ANCHOR_LOCKS: JSON.stringify(locks),
	};
}

export function dirtyGuard(root: string, guard: string): void {
	fs.writeFileSync(path.join(root, "scripts", guard), "#!/bin/sh\nexit 1\n");
}

export interface Repo {
	root: string;
	git: (...a: string[]) => string;
}

export function anchoredTwoGuards({ oneDigest = true } = {}): Repo {
	const root = committedRepo(TWO_GUARDS);
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: root, encoding: "utf8" });
	reviewIn(root, [], buildEnv([]));
	if (oneDigest) dropOwnDigests(root);
	git("add", ANCHORS);
	git("commit", "-qm", "anchor");
	return { root, git };
}

export const writeFile = (root: string, rel: string, text: string) =>
	fs.writeFileSync(path.join(root, rel), text);

export function staleAtHead(): Repo {
	const repo = anchoredTwoGuards();
	writeFile(repo.root, "scripts/lib/deny.sh", "deny() { exit 3; }\n");
	repo.git("commit", "-qam", "change the library unread");
	return repo;
}

export function reviewBranch(root: string): string {
	writeFile(root, "scripts/guard-branch.sh", `${SOURCES_DENY}exit 1\n`);
	return reviewIn(
		root,
		["scripts/guard-branch.sh", "--own", "scripts/guard-branch.sh"],
		buildEnv([]),
	);
}

export const readAnchorsAt = (git: Repo["git"], rev: string) =>
	JSON.parse(git("show", `${rev}:${ANCHORS}`)) as Record<string, string>;

export const shortSha = (git: Repo["git"], rev: string) =>
	git("rev-parse", "--short=9", rev).trim();
