import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { dataOrThrow, readText } from "./file-read.js";
import { defineTemplate } from "./git-fixture.ts";
import {
	ACTING_ROW,
	buildImplicitRows,
	commitInto,
	type Fixture,
	perCaseRoots,
	type Result,
	region,
	reviewIn,
	run,
	SELF_PLUGIN_HOOKS,
	SOURCES_DENY,
} from "./guard-registry-testkit.ts";

const LIBRARY_AND_OWN: Fixture = {
	claude: region(
		"- Stay on `main`. **Enforced** (#110): `scripts/guard-branch.sh` denies the checkout.",
		"- Never amend. **Enforced** (#111): `scripts/guard-amend.sh` denies it.",
	),
	files: {
		"scripts/guard-branch.sh": `${SOURCES_DENY}exit 2\n`,
		"scripts/guard-amend.sh": "#!/bin/sh\nexit 2\n",
		"scripts/act.sh": "#!/bin/sh\nexit 0\n",
		"scripts/lib/deny.sh": "deny() { exit 2; }\n",
		...buildImplicitRows({ "scripts/act.sh": ACTING_ROW }),
		[SELF_PLUGIN_HOOKS]: JSON.stringify({
			hooks: {
				PreToolUse: ["scripts/guard-branch.sh", "scripts/guard-amend.sh"].map(
					(g) => ({
						matcher: "Bash",
						hooks: [{ type: "command", command: `"$CLAUDE_PROJECT_DIR"/${g}` }],
					}),
				),
				PostToolUse: [
					{
						matcher: "Bash",
						hooks: [
							{
								type: "command",
								command: '"$CLAUDE_PROJECT_DIR"/scripts/act.sh',
							},
						],
					},
				],
			},
		}),
	},
};

export const CLAIMS = {
	CLAUDE_CODE_SESSION_ID: "self-session",
	WFC_ANCHOR_LOCKS: "[]",
};

const anchoredRepo = defineTemplate(
	(r) => commitInto(r, LIBRARY_AND_OWN, (at) => reviewIn(at, [], CLAIMS)),
	{ outsideRepo: true },
);

export const { mint } = perCaseRoots("guard-registry-library-moved-");

export function buildRepo() {
	const root = anchoredRepo.instantiate(mint("repo-"));
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
	const write = (files: Record<string, string>) => {
		for (const [rel, body] of Object.entries(files))
			fs.writeFileSync(path.join(root, rel), body);
	};
	const stage = (files: Record<string, string>) => {
		write(files);
		git("add", "--", ...Object.keys(files));
	};
	const commit = (files: Record<string, string>) => {
		stage(files);
		git("commit", "-qm", `change ${Object.keys(files).join(" ")}`);
		return git("rev-parse", "HEAD");
	};
	return { root, git, write, stage, commit };
}

export const LIBRARY = { "scripts/lib/deny.sh": "deny() { exit 0; }\n" };

export const OWN = { "scripts/guard-amend.sh": "#!/bin/sh\nexit 1\n" };

export const gate = (root: string, against = ["--against", "HEAD"]) =>
	run(root, against, { env: CLAIMS });

export const byTag = (r: Result, tag: string) =>
	r.json.findings
		.filter((f) => (f as { tag?: string }).tag === tag)
		.map((f) => f.message);

export const kinds = (r: Result) =>
	r.json.warnings.map((w) => [w.kind, w.guard]);

export function touched(
	root: string,
	config: string,
	extra = ["--shadow-log"],
) {
	return run(root, ["--touched-by", "HEAD", "--root", root, ...extra], {
		env: {
			CLAUDE_CONFIG_DIR: config,
			CLAUDE_CODE_SESSION_ID: "s-1",
			WFC_NOW: "2026-12-15T12:00:00Z",
		},
	});
}

export const readShadowRows = (config: string) => {
	const projects = path.join(config, "projects");
	if (!fs.existsSync(projects)) return [];
	return fs.readdirSync(projects).flatMap((d) => {
		const text = dataOrThrow(
			readText(path.join(projects, d, "stale-prose-library-shadow.jsonl")),
		);
		return text === null
			? []
			: text
					.trim()
					.split("\n")
					.map((l) => JSON.parse(l));
	});
};
