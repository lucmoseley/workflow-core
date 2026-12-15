// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { dataOrThrow, readText } from "./lib/file-read.js";
import { defineTemplate } from "./lib/git-fixture.ts";
import {
	ACTING_ROW,
	buildImplicitRows,
	commitInto,
	dropOwnDigests,
	type Fixture,
	IMPLICIT_MANIFEST,
	perCaseRoots,
	type Result,
	readAnchors,
	region,
	reviewIn,
	run,
	SELF_PLUGIN_HOOKS,
} from "./lib/guard-registry-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

const sourcesDeny = '#!/bin/sh\nsource "$(dirname "$0")/lib/deny.sh"\n';

const LIBRARY_AND_OWN: Fixture = {
	claude: region(
		"- Stay on `main`. **Enforced** (#110): `scripts/guard-branch.sh` denies the checkout.",
		"- Never amend. **Enforced** (#111): `scripts/guard-amend.sh` denies it.",
	),
	files: {
		"scripts/guard-branch.sh": `${sourcesDeny}exit 2\n`,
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

const CLAIMS = {
	CLAUDE_CODE_SESSION_ID: "self-session",
	WFC_ANCHOR_LOCKS: "[]",
};

const anchoredRepo = defineTemplate(
	(r) => commitInto(r, LIBRARY_AND_OWN, (at) => reviewIn(at, [], CLAIMS)),
	{ outsideRepo: true },
);
const { mint } = perCaseRoots("guard-registry-library-moved-");

function repo() {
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

const LIBRARY = { "scripts/lib/deny.sh": "deny() { exit 0; }\n" };
const OWN = { "scripts/guard-amend.sh": "#!/bin/sh\nexit 1\n" };

const gate = (root: string, against = ["--against", "HEAD"]) =>
	run(root, against, { env: CLAIMS });
const byTag = (r: Result, tag: string) =>
	r.json.findings
		.filter((f) => (f as { tag?: string }).tag === tag)
		.map((f) => f.message);
const kinds = (r: Result) => r.json.warnings.map((w) => [w.kind, w.guard]);

describe("a library-only move notifies; a guard's own move refuses (#8136)", () => {
	it("writes each row with both digests", () => {
		const { root } = repo();
		for (const row of Object.values(readAnchors(root)))
			expect(row).toMatch(/^[0-9a-f]{16}:[0-9a-f]{16}$/);
	});

	it("commits a library-only edit, refusing nothing", () => {
		const { root, stage } = repo();
		stage(LIBRARY);
		const r = gate(root);
		expect(r.code).toBe(0);
		expect(byTag(r, "NEW-FAULT")).toEqual([]);
	});

	it("refuses a guard's own edit, listing that guard alone, saying its own file changed", () => {
		const { root, stage } = repo();
		stage(OWN);
		const r = gate(root);
		expect(r.code).toBe(1);
		expect(byTag(r, "NEW-FAULT")).toEqual([
			expect.stringContaining(
				"scripts/guard-amend.sh — the guard's own file changed since the last review",
			),
		]);
		expect(r.report).toContain(
			"node scripts/check-guard-registry.js --review scripts/guard-amend.sh",
		);
		expect(r.report).not.toContain("guard-branch.sh");
	});

	it("refuses an edit to a guard's implicit-behaviours row", () => {
		const { root, stage } = repo();
		stage(
			buildImplicitRows({
				"scripts/act.sh": { ...ACTING_ROW, IMPLICIT: "does something else." },
			}),
		);
		const r = gate(root);
		expect(r.code).toBe(1);
		expect(byTag(r, "NEW-FAULT")).toEqual([
			expect.stringContaining(
				`scripts/act.sh — the guard's own file changed since the last review, or its row in ${IMPLICIT_MANIFEST} did`,
			),
		]);
	});

	it("refuses a mixed commit on the own-file guard only, naming the library-only guard as a notice", () => {
		const { root, stage } = repo();
		stage({ ...OWN, ...LIBRARY });
		const r = gate(root);
		expect(r.code).toBe(1);
		expect(byTag(r, "NEW-FAULT")).toEqual([
			expect.stringContaining("scripts/guard-amend.sh"),
		]);
		expect(byTag(r, "NEW-NOTE")).toEqual([
			expect.stringContaining(
				"scripts/guard-branch.sh — only a library its digest reaches moved",
			),
		]);
		expect(r.report).toContain(
			"node scripts/check-guard-registry.js --review scripts/guard-amend.sh --taking scripts/guard-amend.sh\n",
		);
		expect(r.report).not.toMatch(/--review[^\n]*guard-branch/);
	});

	it("refuses a one-digest row's library move, as before the own digest (cutover)", () => {
		const { root, git, stage } = repo();
		dropOwnDigests(root);
		git("commit", "-qam", "rows in the old form");
		stage(LIBRARY);
		const r = gate(root);
		expect(r.code).toBe(1);
		expect(byTag(r, "NEW-FAULT")).toEqual([
			expect.stringContaining(
				"scripts/guard-branch.sh — the guard or a library its digest hashes changed since the last review, and its row records no own digest",
			),
		]);
	});

	it("reports each row under its kind on a bare run", () => {
		const { root, commit } = repo();
		commit(LIBRARY);
		commit(OWN);
		const r = run(root);
		expect(r.code).toBe(0);
		expect(kinds(r)).toEqual([
			["STALE-PROSE", "scripts/guard-amend.sh"],
			["LIBRARY-MOVED", "scripts/guard-branch.sh"],
		]);
		expect(r.report).toContain(
			"1 guard(s) moved only through a library their digest hashes.",
		);
	});

	it("--review <guard> writes both digests whatever the row's kind", () => {
		const { root, commit } = repo();
		commit(LIBRARY);
		const was = readAnchors(root)["scripts/guard-branch.sh"];
		reviewIn(root, ["scripts/guard-branch.sh"], CLAIMS);
		const now = readAnchors(root)["scripts/guard-branch.sh"];
		expect(now).toMatch(/^[0-9a-f]{16}:[0-9a-f]{16}$/);
		expect(now?.split(":")[1]).toBe(was?.split(":")[1]);
		expect(now).not.toBe(was);
		expect(kinds(run(root))).toEqual([]);
	});

	it("--review --stale re-anchors the own-file row and leaves the library-moved one", () => {
		const { root, commit } = repo();
		commit(LIBRARY);
		commit(OWN);
		const before = readAnchors(root);
		reviewIn(root, ["--stale"], CLAIMS);
		const after = readAnchors(root);
		expect(after["scripts/guard-branch.sh"]).toBe(
			before["scripts/guard-branch.sh"],
		);
		expect(after["scripts/guard-amend.sh"]).not.toBe(
			before["scripts/guard-amend.sh"],
		);
		expect(kinds(run(root))).toEqual([
			["LIBRARY-MOVED", "scripts/guard-branch.sh"],
		]);
	});

	it("refuses own moves only in the pre-push form", () => {
		const { root, git, commit } = repo();
		const tip = git("rev-parse", "HEAD");
		const library = commit(LIBRARY);
		expect(gate(root, ["--against", tip, "--head", library]).code).toBe(0);
		const own = commit(OWN);
		const r = gate(root, ["--against", tip, "--head", own]);
		expect(r.code).toBe(1);
		expect(byTag(r, "NEW-FAULT")).toEqual([
			expect.stringContaining("scripts/guard-amend.sh"),
		]);
	});
});

describe("--touched-by names a library-moved row and logs the commit (#8136)", () => {
	function touched(root: string, config: string, extra = ["--shadow-log"]) {
		return run(root, ["--touched-by", "HEAD", "--root", root, ...extra], {
			env: {
				CLAUDE_CONFIG_DIR: config,
				CLAUDE_CODE_SESSION_ID: "s-1",
				WFC_NOW: "2026-12-15T12:00:00Z",
			},
		});
	}
	const shadowRows = (config: string) => {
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

	it("names the row, its library and rule line under the lander lead, and appends one shadow row", () => {
		const { root, git, commit } = repo();
		const sha = commit(LIBRARY);
		const config = mint("config-");
		const committedTree = path.join(mint("committed-"), "tree");
		git("worktree", "add", "-q", "--detach", committedTree, sha);
		const r = touched(committedTree, config);
		expect(r.code).toBe(0);
		expect(kinds(r)).toEqual([["LIBRARY-MOVED", "scripts/guard-branch.sh"]]);
		expect(r.report).toContain(
			"The queue lander re-anchors them when the branch lands; nothing is owed unless a rule below is now false",
		);
		expect(r.report).toContain(
			"LIBRARY-MOVED  scripts/guard-branch.sh (through scripts/lib/deny.sh)",
		);
		expect(r.report).toContain("rule:  CLAUDE.md:");
		expect(r.report).not.toContain("--review <guard-path>");
		touched(root, config);
		const rows = shadowRows(config);
		expect(rows).toEqual([
			{
				sha,
				at: "2026-12-15T12:00:00.000Z",
				guards: ["scripts/guard-branch.sh"],
				libraries: ["scripts/lib/deny.sh"],
				repo: path.basename(root),
				branch: git("symbolic-ref", "--short", "HEAD"),
				session: "s-1",
				ownMoved: [],
			},
		]);
		expect(sha).toMatch(/^[0-9a-f]{40}$/);
	});

	it("reports, without failing, a shadow row it cannot write", () => {
		const { root, commit } = repo();
		commit(LIBRARY);
		const config = path.join(mint("config-"), "a-file");
		fs.writeFileSync(config, "");
		const r = touched(root, config);
		expect(r.code).toBe(0);
		expect(r.report).toContain("shadow row not written (");
	});

	it("records the own-moved guards of a mixed commit, owing the re-read for them", () => {
		const { root, commit } = repo();
		commit({ ...OWN, ...LIBRARY });
		const config = mint("config-");
		const r = touched(root, config);
		expect(kinds(r)).toEqual([
			["STALE-PROSE", "scripts/guard-amend.sh"],
			["LIBRARY-MOVED", "scripts/guard-branch.sh"],
		]);
		expect(r.report).toContain("--review <guard-path>");
		expect(shadowRows(config)).toEqual([
			expect.objectContaining({ ownMoved: ["scripts/guard-amend.sh"] }),
		]);
	});

	it("names nothing and logs nothing for a merge bringing in a row its other parent already moved through a library (#8136)", () => {
		const { root, git, commit } = repo();
		git("checkout", "-q", "-b", "side");
		commit({ "notes.txt": "side\n" });
		git("checkout", "-q", "-");
		commit(LIBRARY);
		git("checkout", "-q", "side");
		git("merge", "-q", "--no-ff", "--no-edit", "-");
		const config = mint("config-");
		const r = touched(root, config);
		expect(kinds(r)).toEqual([]);
		expect(shadowRows(config)).toEqual([]);
	});

	it("names a detached session worktree's queue ref as the shadow row's branch", () => {
		const { root, git } = repo();
		const tree = path.join(root, ".claude", "worktrees", "implement-77-abcdef");
		git("worktree", "add", "-q", "--detach", tree);
		const inTree = (...args: string[]) =>
			execFileSync("git", args, { cwd: tree, encoding: "utf8" }).trim();
		for (const [rel, body] of Object.entries(LIBRARY))
			fs.writeFileSync(path.join(tree, rel), body);
		inTree("commit", "-qam", "library");
		const config = mint("config-");
		touched(tree, config);
		expect(shadowRows(config)).toEqual([
			expect.objectContaining({
				sha: inTree("rev-parse", "HEAD"),
				branch: "queue/implement-77-abcdef",
			}),
		]);
	});

	it("logs a merge only for a library the merge itself changed against every parent (#6784)", () => {
		const { root, git, stage } = repo();
		git("checkout", "-q", "-b", "side");
		git("commit", "-q", "--allow-empty", "-m", "side");
		git("checkout", "-q", "-");
		git("merge", "-q", "--no-ff", "--no-commit", "side");
		stage(LIBRARY);
		git("commit", "-q", "--no-edit");
		const config = mint("config-");
		const r = touched(root, config);
		expect(kinds(r)).toEqual([["LIBRARY-MOVED", "scripts/guard-branch.sh"]]);
		expect(shadowRows(config)).toEqual([
			expect.objectContaining({
				guards: ["scripts/guard-branch.sh"],
				libraries: ["scripts/lib/deny.sh"],
			}),
		]);
	});

	it("logs nothing without --shadow-log, nor for a commit that moved no row through a library", () => {
		const { root, commit } = repo();
		commit(LIBRARY);
		const config = mint("config-");
		touched(root, config, []);
		commit(OWN);
		touched(root, config);
		expect(shadowRows(config)).toEqual([]);
	});
});

describe("--reanchor-library-moved, the queue lander's step (#8136)", () => {
	const reanchor = (root: string) =>
		runInProcess(
			path.join(root, "scripts", "check-guard-registry.js"),
			["--root", root, "--reanchor-library-moved"],
			{ cwd: root, env: { ...process.env, ...CLAIMS } },
		).stdout;

	it("re-anchors library-moved rows, upgrades fresh one-digest rows, and leaves own moves stale", () => {
		const { root, git, commit } = repo();
		dropOwnDigests(root);
		git("commit", "-qam", "rows in the old form");
		const oneDigest = readAnchors(root);
		reviewIn(root, ["scripts/guard-branch.sh"], CLAIMS);
		git("commit", "-qam", "guard-branch in the two-digest form");
		commit({ ...LIBRARY, ...OWN });
		const out = reanchor(root);
		expect(out).toContain(
			"1 row(s) moved only through a library re-anchored (scripts/guard-branch.sh), 1 fresh row(s) rewritten in the two-digest form.",
		);
		const after = readAnchors(root);
		expect(after["scripts/act.sh"]).toMatch(
			new RegExp(`^${oneDigest["scripts/act.sh"]}:[0-9a-f]{16}$`),
		);
		expect(after["scripts/guard-amend.sh"]).toBe(
			oneDigest["scripts/guard-amend.sh"],
		);
		expect(kinds(run(root))).toEqual([
			["STALE-PROSE", "scripts/guard-amend.sh"],
		]);
	});
});
