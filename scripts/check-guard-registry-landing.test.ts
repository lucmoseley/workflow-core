// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
	ACTING_ROW,
	ANCHORS,
	build,
	buildEventWiring,
	buildImplicitRows,
	buildOwnClaimsEnv,
	committedRepo,
	hooksWiring,
	IMPLICIT_MANIFEST,
	region,
	removeTemps,
	reviewEnv,
	reviewIn,
	run,
	SELF_PLUGIN_HOOKS,
	TWO_GUARDS,
	templateOf,
	temps,
} from "./lib/guard-registry-testkit.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { runInProcess } from "./lib/run-in-process.js";

afterEach(removeTemps);

describe("--against HEAD, the shape .husky/pre-commit's guard-registry gate runs (mantahostels#2077)", () => {
	const kept =
		"- Stay on `main`. **Enforced** (#110): `scripts/guard-branch.sh` denies it.";
	const preexisting =
		"- A pre-existing gap. **Enforced** (#1): `scripts/guard-preexisting.sh` denies it.";
	const clean = region(kept, preexisting);
	const cleanFiles = {
		"scripts/guard-branch.sh": "#!/bin/sh\nexit 0\n",
		[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-branch.sh"),
	};

	it("reports the fault a staged change adds over a clean HEAD", () => {
		const root = committedRepo({ claude: clean, files: cleanFiles });
		fs.writeFileSync(
			path.join(root, "CLAUDE.md"),
			region(
				kept,
				preexisting,
				"- A new rule. **Enforced** (#2077): `scripts/guard-nope.sh` denies it.",
			),
		);
		execFileSync("git", ["add", "-A"], { cwd: root });

		const r = run(root, ["--against", "HEAD"]);
		expect(r.code).toBe(1);
		expect(r.kinds).toEqual(["NEW-FAULT"]);
		expect(r.json.findings[0].message).toContain("does not exist");
	});

	it("passes when the staged tree adds no fault HEAD did not already carry", () => {
		const root = committedRepo({ claude: clean, files: cleanFiles });
		fs.mkdirSync(path.join(root, "docs"), { recursive: true });
		fs.writeFileSync(path.join(root, "docs", "note.md"), "unrelated\n");
		execFileSync("git", ["add", "-A"], { cwd: root });

		const r = run(root, ["--against", "HEAD"]);
		expect(r.code).toBe(0);
		expect(r.kinds).toEqual([]);
	});

	it("reports the materialised side's gitignore filter as not run, never FAILED OPEN (#710)", () => {
		const root = committedRepo({ claude: clean, files: cleanFiles });
		const r = keptSpawn("fd").spawnSync(
			"node",
			[
				path.join(root, "scripts", "check-guard-registry.js"),
				"--against",
				"HEAD",
			],
			{
				cwd: root,
				encoding: "utf8",
				env: {
					...process.env,
					CLAUDE_PROJECT_DIR: root,
					WFC_RULES_DIR: "",
					WFC_RULES_FALLBACK_DIR: "",
				},
			},
		);
		expect(r.status).toBe(0);
		expect(r.stderr + r.stdout).toContain("Gitignore filter: not run");
		expect(r.stderr + r.stdout).not.toContain("FAILED OPEN");
	});
});

describe("--touched-by <rev>, the post-commit notice (#2375)", () => {
	const sourcesDeny = '#!/bin/sh\nsource "$(dirname "$0")/lib/deny.sh"\n';
	const SharedLib: typeof TWO_GUARDS = {
		...TWO_GUARDS,
		files: {
			...TWO_GUARDS.files,
			"scripts/guard-amend.sh": `${sourcesDeny}exit 2\n`,
		},
	};

	const twoGuardsRepo = templateOf(() =>
		committedRepo(TWO_GUARDS, (r) => reviewIn(r)),
	);
	const sharedLibRepo = templateOf(() =>
		committedRepo(SharedLib, (r) => reviewIn(r)),
	);

	function anchoredRepo(make = twoGuardsRepo) {
		const root = make();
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

	const touched = (root: string) =>
		run(root, ["--touched-by", "HEAD", "--root", root]);

	it("names a guard whose library the commit changed, through it, with its rule and the --review line", () => {
		const { root, commit } = anchoredRepo();
		commit("scripts/lib/deny.sh", "deny() { exit 0; }\n");
		const r = touched(root);
		expect(r.code).toBe(0);
		expect(r.json.warnings.map((w) => [w.kind, w.guard])).toEqual([
			["STALE-PROSE", "scripts/guard-branch.sh"],
		]);
		expect(r.report).toContain(
			"STALE-PROSE  scripts/guard-branch.sh (through scripts/lib/deny.sh)",
		);
		expect(r.report).toContain("rule:  CLAUDE.md:");
		expect(r.report).toContain(
			"node scripts/check-guard-registry.js --review <guard-path>",
		);
	});

	it("names a guard whose library a merge brought in from its second parent (#6345)", () => {
		const { root, git, commit } = anchoredRepo();
		git("checkout", "-qb", "side");
		commit("scripts/lib/deny.sh", "deny() { exit 0; }\n");
		git("checkout", "-q", "-");
		fs.mkdirSync(path.join(root, "docs"), { recursive: true });
		commit("docs/note.md", "unrelated\n");
		git("merge", "--no-ff", "-qm", "merge side", "side");
		const r = touched(root);
		expect(r.code).toBe(0);
		expect(r.json.warnings.map((w) => [w.kind, w.guard])).toEqual([
			["STALE-PROSE", "scripts/guard-branch.sh"],
		]);
		expect(r.report).toContain(
			"STALE-PROSE  scripts/guard-branch.sh (through scripts/lib/deny.sh)",
		);
		expect(r.report).toContain(
			"node scripts/check-guard-registry.js --review <guard-path>",
		);
	});

	it("is OK for a merge whose second parent brought only files no guard hashes (#6345)", () => {
		const { root, git, commit } = anchoredRepo();
		git("checkout", "-qb", "side");
		fs.mkdirSync(path.join(root, "docs"), { recursive: true });
		commit("docs/note.md", "unrelated\n");
		git("checkout", "-q", "-");
		commit("scripts/lib/deny.sh", "deny() { exit 0; }\n");
		git("merge", "--no-ff", "-qm", "merge side", "side");
		const r = touched(root);
		expect(r.code).toBe(0);
		expect(r.json.warnings).toEqual([]);
	});

	it("is OK where the commit re-anchored what it changed", () => {
		const { root, commit } = anchoredRepo();
		fs.writeFileSync(
			path.join(root, "scripts", "guard-amend.sh"),
			"#!/bin/sh\nexit 1\n",
		);
		reviewIn(root, ["scripts/guard-amend.sh"], buildOwnClaimsEnv(root));
		commit("scripts/guard-amend.sh", "#!/bin/sh\nexit 1\n", [ANCHORS]);
		const r = touched(root);
		expect(r.code).toBe(0);
		expect(r.json.warnings).toEqual([]);
	});

	it("leaves a guard stale from before to the full run, where this commit did not touch it", () => {
		const { root, commit } = anchoredRepo();
		commit("scripts/guard-amend.sh", "#!/bin/sh\nexit 1\n");
		commit(
			"CLAUDE.md",
			`${fs.readFileSync(path.join(root, "CLAUDE.md"), "utf8")}\n`,
		);
		expect(touched(root).json.warnings).toEqual([]);
		expect(run(root).json.warnings.map((w) => w.guard)).toEqual([
			"scripts/guard-amend.sh",
		]);
	});

	it("names a guard the commit re-anchored on disk but left its anchor out of", () => {
		const { root, commit } = anchoredRepo();
		fs.writeFileSync(
			path.join(root, "scripts", "guard-amend.sh"),
			"#!/bin/sh\nexit 1\n",
		);
		reviewIn(root, ["scripts/guard-amend.sh"]);
		commit("scripts/guard-amend.sh", "#!/bin/sh\nexit 1\n");
		const r = touched(root);
		expect(r.code).toBe(0);
		expect(r.json.warnings.map((w) => w.guard)).toEqual([
			"scripts/guard-amend.sh",
		]);
		expect(r.report).toContain(
			"node scripts/check-guard-registry.js --review <guard-path>",
		);
		expect(r.report).toContain(`and commit ${ANCHORS}`);
	});

	it("names an anchored guard the commit deleted, and --review <path> drops its anchor", () => {
		const { root, commit } = anchoredRepo();
		commit("scripts/guard-amend.sh", null);
		const r = touched(root);
		expect(r.code).toBe(0);
		expect(r.json.warnings.map((w) => [w.kind, w.guard])).toEqual([
			["GUARD-GONE", "scripts/guard-amend.sh"],
		]);
		expect(r.report).toContain("rule:  CLAUDE.md:");
		expect(r.report).toContain(
			"node scripts/check-guard-registry.js --review <guard-path>",
		);
		expect(reviewIn(root, ["scripts/guard-amend.sh"])).toContain(
			"dropped scripts/guard-amend.sh — file does not exist",
		);
		expect(
			Object.keys(
				JSON.parse(fs.readFileSync(path.join(root, ANCHORS), "utf8")),
			),
		).toEqual(["scripts/guard-branch.sh"]);
	});

	it("names only the guard a shared library's commit expired, not one stale before it (#6326)", () => {
		const { root, commit } = anchoredRepo(sharedLibRepo);
		commit("scripts/guard-amend.sh", `${sourcesDeny}exit 1\n`);
		commit("scripts/lib/deny.sh", "deny() { exit 0; }\n");
		const r = touched(root);
		expect(r.code).toBe(0);
		expect(r.json.warnings.map((w) => [w.kind, w.guard])).toEqual([
			["STALE-PROSE", "scripts/guard-branch.sh"],
		]);
	});

	it("judges reach on the commit, not on an uncommitted edit that drops a guard's library (#6326)", () => {
		const { root, commit } = anchoredRepo();
		fs.writeFileSync(
			path.join(root, "scripts/guard-branch.sh"),
			"#!/bin/sh\nexit 2\n",
		);
		commit("scripts/lib/deny.sh", "deny() { exit 0; }\n");
		expect(touched(root).json.warnings.map((w) => w.guard)).toEqual([
			"scripts/guard-branch.sh",
		]);
	});

	it("names a guard stale before the commit where the commit rewrote its anchor to a wrong digest (#6326)", () => {
		const { root, commit } = anchoredRepo(sharedLibRepo);
		commit("scripts/guard-amend.sh", `${sourcesDeny}exit 1\n`);
		const anchors = JSON.parse(
			fs.readFileSync(path.join(root, ANCHORS), "utf8"),
		);
		fs.writeFileSync(path.join(root, "scripts/lib/deny.sh"), "deny() { :; }\n");
		commit(
			ANCHORS,
			`${JSON.stringify({ ...anchors, "scripts/guard-amend.sh": "0000000000000000" })}\n`,
			["scripts/lib/deny.sh"],
		);
		const r = touched(root);
		expect(r.json.warnings.map((w) => w.guard)).toEqual([
			"scripts/guard-amend.sh",
			"scripts/guard-branch.sh",
		]);
	});

	it("is BROKEN where the commit's parent will not read, as in a shallow clone (#6326)", () => {
		const { root, commit } = anchoredRepo();
		commit("scripts/lib/deny.sh", "deny() { exit 0; }\n");
		const shallow = fs.mkdtempSync(path.join(os.tmpdir(), "shallow-"));
		temps.push(shallow);
		execFileSync("git", [
			"clone",
			"-q",
			"--depth",
			"1",
			`file://${root}`,
			shallow,
		]);
		const r = run(shallow, ["--touched-by", "HEAD", "--root", shallow]);
		expect(r.code).toBe(2);
		expect(JSON.stringify(r.json)).toContain(
			"a shallow clone?): fetch it with  git fetch --deepen=1  and run again",
		);
	});

	it("reads a commit whose guards' files pass one git read's buffer (#6326)", () => {
		const { root, commit } = anchoredRepo(sharedLibRepo);
		const big = `deny() { exit 0; }\n${"#".repeat(9 * 1024 * 1024)}\n`;
		commit("scripts/lib/deny.sh", big);
		const r = touched(root);
		expect(r.code).toBe(0);
		expect(r.json.warnings.map((w) => w.guard)).toEqual([
			"scripts/guard-amend.sh",
			"scripts/guard-branch.sh",
		]);
	});

	it("is BROKEN, in the words .husky/post-commit prints aloud, past its git ceiling (#2210)", () => {
		const { root, commit } = anchoredRepo();
		commit("scripts/guard-amend.sh", "#!/bin/sh\nexit 1\n");
		const r = run(root, ["--touched-by", "HEAD", "--root", root], {
			cwd: root,
			env: { WFC_TOUCHED_BY_CEILING_MS: "1" },
		});
		expect(r.code).toBe(2);
		expect(JSON.stringify(r.json)).toMatch(
			/--touched-by passed its \S+ ceiling/,
		);
	});

	it("is BROKEN where the anchors the commit carries are not a JSON object", () => {
		const { root, commit } = anchoredRepo();
		commit(ANCHORS, "[]\n");
		const r = touched(root);
		expect(r.code).toBe(2);
		expect(JSON.stringify(r.json)).toContain(
			`${ANCHORS} at HEAD is not a JSON object of digests; restore it, re-anchor with  node scripts/check-guard-registry.js --review`,
		);
	});

	it("names a guard through the library it runs from a variable (#2487)", () => {
		const guard = "scripts/guard-rewrite.sh";
		const lib = "scripts/lib/rewrite.js";
		const root = committedRepo({
			claude: region(
				`- One rewrite per dispatch. **Enforced** (#2013): \`${guard}\` rewrites it.`,
			),
			files: {
				[guard]:
					'#!/bin/bash\nhere="$(dirname "$0")"\nlib="$here/lib/rewrite.js"\nnode "$lib"\n',
				[lib]: "module.exports = {};\n",
				[SELF_PLUGIN_HOOKS]: hooksWiring(guard),
			},
		});
		reviewIn(root);
		const git = (...args: string[]) =>
			execFileSync("git", args, { cwd: root, encoding: "utf8" });
		git("add", "--", ANCHORS);
		git("commit", "-qm", "anchor", "--", ANCHORS);
		fs.appendFileSync(path.join(root, lib), "\n// changed\n");
		git("commit", "-qm", "change the lib", "--", lib);

		const r = touched(root);
		expect(r.code).toBe(0);
		expect(r.json.warnings.map((w) => [w.kind, w.guard])).toEqual([
			["STALE-PROSE", guard],
		]);
		expect(r.report).toContain(`STALE-PROSE  ${guard} (through ${lib})`);
		expect(r.report).toContain(
			"node scripts/check-guard-registry.js --review <guard-path>",
		);
	});

	describe("through the implicit-behaviours manifest (#6261)", () => {
		const buildRow = (does: string) => ({ ...ACTING_ROW, IMPLICIT: does });
		const rows = {
			"scripts/act.sh": buildRow("acts on a session."),
			"scripts/other.sh": buildRow("acts on another session."),
		};

		const otherStaleRepo = templateOf(() => {
			const root = committedRepo(
				{
					claude: region("- A rule. **Unenforceable**: nothing can check it."),
					files: {
						"scripts/act.sh": "#!/bin/sh\nexit 0\n",
						"scripts/other.sh": "#!/bin/sh\nexit 0\n",
						...buildImplicitRows(rows),
						[SELF_PLUGIN_HOOKS]: buildEventWiring(
							"PostToolUse",
							"scripts/act.sh",
							"scripts/other.sh",
						),
					},
				},
				(r) => reviewIn(r),
			);
			fs.writeFileSync(
				path.join(root, "scripts/other.sh"),
				"#!/bin/sh\nexit 1\n",
			);
			execFileSync("git", ["commit", "-qam", "unanchored other.sh"], {
				cwd: root,
			});
			return root;
		});

		function editRepo() {
			const root = otherStaleRepo();
			const git = (...args: string[]) =>
				execFileSync("git", args, { cwd: root, encoding: "utf8" });
			const write = (rel: string, body: string) =>
				fs.writeFileSync(path.join(root, rel), body);
			const commit = (...rels: string[]) => {
				git("add", "--", ...rels);
				git("commit", "-qm", "x", "--", ...rels);
			};
			return { root, git, write, commit };
		}

		it("names no other row where the commit adds one row and re-anchors it", () => {
			const { root, git, write, commit } = editRepo();
			write("scripts/new.sh", "#!/bin/sh\nexit 0\n");
			git("add", "--", "scripts/new.sh");
			write(
				IMPLICIT_MANIFEST,
				JSON.stringify({
					...rows,
					"scripts/new.sh": buildRow("acts on a new session."),
				}),
			);
			write(
				SELF_PLUGIN_HOOKS,
				buildEventWiring(
					"PostToolUse",
					"scripts/act.sh",
					"scripts/other.sh",
					"scripts/new.sh",
				),
			);
			reviewIn(root, ["scripts/new.sh"], buildOwnClaimsEnv(root));
			commit("scripts/new.sh", IMPLICIT_MANIFEST, SELF_PLUGIN_HOOKS, ANCHORS);
			const r = touched(root);
			expect(r.code).toBe(0);
			expect(r.json.warnings).toEqual([]);
			expect(run(root).json.warnings.map((w) => w.guard)).toEqual([
				"scripts/other.sh",
			]);
		});

		it("names the row the commit rewrote and left unanchored, through the manifest", () => {
			const { root, write, commit } = editRepo();
			write(
				IMPLICIT_MANIFEST,
				JSON.stringify({
					...rows,
					"scripts/act.sh": buildRow("acts on a session, now differently."),
				}),
			);
			commit(IMPLICIT_MANIFEST);
			const r = touched(root);
			expect(r.code).toBe(0);
			expect(r.json.warnings.map((w) => [w.kind, w.guard])).toEqual([
				["STALE-PROSE", "scripts/act.sh"],
			]);
			expect(r.report).toContain(
				`STALE-PROSE  scripts/act.sh (through ${IMPLICIT_MANIFEST})`,
			);
			expect(r.report).toContain(
				"node scripts/check-guard-registry.js --review <guard-path>",
			);
		});
	});

	it("refuses --review beside it", () => {
		const root = build({ claude: region() });
		const r = runInProcess(
			path.join(root, "scripts", "check-guard-registry.js"),
			["--touched-by", "HEAD", "--review"],
			{ env: reviewEnv(root), cwd: root },
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("does not combine with --review");
	});
});

describe("scripts/landing-registry-gate.js refuses only the faults a queue push adds to main's tree (#3074)", () => {
	let template = "";
	const claims = {
		CLAUDE_CODE_SESSION_ID: "self-session",
		WFC_ANCHOR_LOCKS: "[]",
	};
	beforeAll(() => {
		const built = committedRepo(TWO_GUARDS, (r) => {
			reviewIn(r, [], claims);
			fs.copyFileSync(
				path.join(__dirname, "landing-registry-gate.js"),
				path.join(r, "scripts", "landing-registry-gate.js"),
			);
		});
		temps.splice(temps.indexOf(built), 1);
		template = built;
	});
	afterAll(() => fs.rmSync(template, { recursive: true, force: true }));

	function repo() {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "guard-registry-"));
		temps.push(root);
		fs.cpSync(template, root, { recursive: true });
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

	const push = (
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
					...claims,
					WFC_ANCHOR_LOCKS: JSON.stringify(locks),
					CLAUDE_PROJECT_DIR: root,
					WFC_RULES_DIR: "",
					WFC_RULES_FALLBACK_DIR: "",
					WFC_MODULES: "",
				},
			},
		);
	};
	const preCommit = (root: string) =>
		run(root, ["--against", "HEAD"], { env: claims });

	it("refuses an anchors write computed on base A and committed onto base B, which A's pre-commit passes, naming the row and the re-anchor command", () => {
		const { root, git, commit, read } = repo();
		const x = git("rev-parse", "HEAD");
		fs.writeFileSync(
			path.join(root, "scripts/lib/deny.sh"),
			"deny() { exit 0; }\n",
		);
		reviewIn(root, [], buildOwnClaimsEnv(root));
		git("add", "-A");
		expect(preCommit(root).code).toBe(0);
		const anchorsOnA = read(ANCHORS);
		git("reset", "-q", "--hard", x);
		commit({ "scripts/guard-amend.sh": "#!/bin/sh\nexit 1\n" }, "amend");
		reviewIn(root, ["scripts/guard-amend.sh"], claims);
		const tip = commit({}, "re-anchor amend");
		const sha = commit(
			{
				[ANCHORS]: anchorsOnA,
				"scripts/lib/deny.sh": "deny() { exit 0; }\n",
			},
			"A's re-anchor onto B",
		);
		const r = push(root, { sha, tip });
		expect(r.status, r.stderr).toBe(2);
		expect(r.stderr).toContain("STALE-PROSE  scripts/guard-amend.sh");
		expect(r.stderr).toContain(
			"node scripts/check-guard-registry.js --review scripts/guard-amend.sh",
		);
		expect(r.stderr).toContain(`git worktree add --detach <dir> ${sha}`);
		expect(r.stderr).toContain(`pre-push: refused — ${sha}`);
	});

	it("refuses the twin of a commit that moved a row already stale on a diverged branch, onto a main where it was fresh, naming the row and the re-anchor command", () => {
		const { root, git, commit } = repo();
		const tip = git("rev-parse", "HEAD");
		commit(
			{
				"scripts/guard-branch.sh":
					'#!/bin/sh\nsource "$(dirname "$0")/lib/deny.sh"\nexit 3\n',
			},
			"diverge",
		);
		fs.writeFileSync(
			path.join(root, "scripts/lib/deny.sh"),
			"deny() { exit 0; }\n",
		);
		git("add", "-A");
		expect(preCommit(root).code).toBe(0);
		const local = commit({}, "move a row stale here");
		git("checkout", "-q", "-b", "onto-main", tip);
		git("cherry-pick", local);
		const sha = git("rev-parse", "HEAD");
		const r = push(root, { sha, tip });
		expect(r.status, r.stderr).toBe(2);
		expect(r.stderr).toContain("STALE-PROSE  scripts/guard-branch.sh");
		expect(r.stderr).toContain(
			"node scripts/check-guard-registry.js --review scripts/guard-branch.sh",
		);
	});

	it("refuses a row whose guard a live neighbour holds dirty in the shared tree, whose bytes the push does not carry", () => {
		const { root, git, commit } = repo();
		const tip = git("rev-parse", "HEAD");
		const sha = commit(
			{ "scripts/guard-amend.sh": "#!/bin/sh\nexit 1\n" },
			"stale",
		);
		fs.writeFileSync(
			path.join(root, "scripts/guard-amend.sh"),
			"#!/bin/sh\nexit 4\n",
		);
		const r = push(root, { sha, tip }, [
			{
				path: "scripts/guard-amend.sh",
				sessionId: "neighbour-session",
				pid: 4242,
				alive: true,
				claimedAt: new Date().toISOString(),
			},
		]);
		expect(r.status, r.stderr).toBe(2);
		expect(r.stderr).not.toContain("not refusing");
		expect(r.stderr).toContain("STALE-PROSE  scripts/guard-amend.sh");
	});

	it("passes a push whose tree carries only the stale rows main's tip already has", () => {
		const { root, commit } = repo();
		const tip = commit(
			{ "scripts/guard-amend.sh": "#!/bin/sh\nexit 1\n" },
			"stale on main",
		);
		fs.mkdirSync(path.join(root, "docs"), { recursive: true });
		const sha = commit({ "docs/note.md": "unrelated\n" }, "unrelated");
		const r = push(root, { sha, tip });
		expect(r.status, r.stderr).toBe(0);
	});
});

describe("scripts/landing-registry-gate.js judges a push to a queue ref on main's tree (#4458)", () => {
	const claims = {
		CLAUDE_CODE_SESSION_ID: "self-session",
		WFC_ANCHOR_LOCKS: "[]",
	};
	const repo = templateOf(() =>
		committedRepo(TWO_GUARDS, (r) => {
			reviewIn(r, [], claims);
			fs.copyFileSync(
				path.join(__dirname, "landing-registry-gate.js"),
				path.join(r, "scripts", "landing-registry-gate.js"),
			);
		}),
	);
	const Zero = "0".repeat(40);

	function staleOnTip({ main = true } = {}) {
		const root = repo();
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

	const buildGateEnv = (
		root: string,
		inherited: Record<string, string> = {},
	) => ({
		...process.env,
		...claims,
		CLAUDE_PROJECT_DIR: root,
		WFC_RULES_DIR: "",
		WFC_RULES_FALLBACK_DIR: "",
		WFC_MODULES: "",
		...inherited,
	});

	const push = (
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

	it("refuses a push creating a queue ref whose tree expires a row fresh on origin/main's tip, naming main", () => {
		const { root, tip, sha } = staleOnTip();
		const r = push(root, `HEAD ${sha} refs/heads/queue/wt-a ${Zero}`);
		expect(r.status, r.stderr).toBe(2);
		expect(r.stderr).toContain("STALE-PROSE  scripts/guard-amend.sh");
		expect(r.stderr).toContain(
			`pre-push: refused — ${sha} expires guard-registry row(s) on main's tree at ${tip}`,
		);
	});

	it("keeps its refusal exit when its stderr reader closed before the report, as 'refuses a push creating a queue ref whose tree expires a row fresh on origin/main's tip, naming main' does with it open (#6812)", async () => {
		const { root, sha } = staleOnTip();
		const child = keptSpawn("fd").spawn(
			"node",
			[path.join(root, "scripts", "landing-registry-gate.js")],
			{
				cwd: root,
				stdio: ["pipe", "ignore", "pipe"],
				env: buildGateEnv(root),
			},
		);
		const status = new Promise<number | null>((resolve) =>
			child.on("close", resolve),
		);
		child.stderr.destroy();
		child.stdin.end(`HEAD ${sha} refs/heads/queue/wt-a ${Zero}\n`);
		expect(await status).toBe(2);
	});

	it("judges a fast-forward of a queue ref against main's tip, not the ref's own", () => {
		const { root, tip, sha } = staleOnTip();
		const r = push(root, `HEAD ${sha} refs/heads/queue/wt-a ${sha}`);
		expect(r.status, r.stderr).toBe(2);
		expect(r.stderr).toContain(`on main's tree at ${tip},`);
	});

	it("passes, printed, a queue push in a clone holding no origin/main", () => {
		const { root, sha } = staleOnTip({ main: false });
		const r = push(root, `HEAD ${sha} refs/heads/queue/wt-a ${Zero}`);
		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr).toContain("holds no origin/main to judge queue/wt-a");
	});

	it.each([
		"refs/heads/lander/batch-0",
		"refs/heads/dropped/wt-a",
		"refs/heads/queue",
	])("leaves a push to %s unjudged", (ref) => {
		const { root, sha } = staleOnTip();
		const r = push(root, `HEAD ${sha} ${ref} ${Zero}`);
		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr).toBe("");
	});

	it("leaves a queue ref's deletion unjudged", () => {
		const { root, sha } = staleOnTip();
		const r = push(root, `(delete) ${Zero} refs/heads/queue/wt-a ${sha}`);
		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr).toBe("");
	});
});
