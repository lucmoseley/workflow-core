// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { defineTemplate } from "./lib/git-fixture.ts";
import {
	build,
	mint,
	runTouchedBy,
} from "./lib/guard-registry-landing-testkit.ts";
import {
	ACTING_ROW,
	ANCHORS,
	buildEventWiring,
	buildImplicitRows,
	buildOwnClaimsEnv,
	commitInto,
	IMPLICIT_MANIFEST,
	region,
	reviewEnv,
	reviewIn,
	run,
	SELF_PLUGIN_HOOKS,
} from "./lib/guard-registry-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

describe("--touched-by <rev>, the post-commit notice (#2375)", () => {
	describe("through the implicit-behaviours manifest (#6261)", () => {
		const buildRow = (does: string) => ({ ...ACTING_ROW, IMPLICIT: does });
		const rows = {
			"scripts/act.sh": buildRow("acts on a session."),
			"scripts/other.sh": buildRow("acts on another session."),
		};

		const otherStaleRepo = defineTemplate(
			(root) => {
				commitInto(
					root,
					{
						claude: region(
							"- A rule. **Unenforceable**: nothing can check it.",
						),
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
			},
			{ outsideRepo: true },
		);

		function editRepo() {
			const root = otherStaleRepo.instantiate(mint("repo-"));
			const git = (...args: string[]) =>
				execFileSync("git", args, { cwd: root, encoding: "utf8" });
			const writeFile = (rel: string, body: string) =>
				fs.writeFileSync(path.join(root, rel), body);
			const commit = (...rels: string[]) => {
				git("add", "--", ...rels);
				git("commit", "-qm", "x", "--", ...rels);
			};
			return { root, git, writeFile, commit };
		}

		it("names no other row where the commit adds one row and re-anchors it", () => {
			const { root, git, writeFile, commit } = editRepo();
			writeFile("scripts/new.sh", "#!/bin/sh\nexit 0\n");
			git("add", "--", "scripts/new.sh");
			writeFile(
				IMPLICIT_MANIFEST,
				JSON.stringify({
					...rows,
					"scripts/new.sh": buildRow("acts on a new session."),
				}),
			);
			writeFile(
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
			const r = runTouchedBy(root);
			expect(r.code).toBe(0);
			expect(r.json.warnings).toEqual([]);
			expect(run(root).json.warnings.map((w) => w.guard)).toEqual([
				"scripts/other.sh",
			]);
		});

		it("names the row the commit rewrote and left unanchored, through the manifest", () => {
			const { root, writeFile, commit } = editRepo();
			writeFile(
				IMPLICIT_MANIFEST,
				JSON.stringify({
					...rows,
					"scripts/act.sh": buildRow("acts on a session, now differently."),
				}),
			);
			commit(IMPLICIT_MANIFEST);
			const r = runTouchedBy(root);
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
