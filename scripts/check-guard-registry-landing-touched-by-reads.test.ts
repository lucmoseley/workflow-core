// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	anchoredRepo,
	committedRepo,
	mint,
	runTouchedBy,
	sharedLibRepo,
} from "./lib/guard-registry-landing-testkit.ts";
import {
	ANCHORS,
	hooksWiring,
	region,
	reviewIn,
	run,
	SELF_PLUGIN_HOOKS,
	SOURCES_DENY,
} from "./lib/guard-registry-testkit.ts";

describe("--touched-by <rev>, the post-commit notice (#2375)", () => {
	it("names a guard stale before the commit where the commit rewrote its anchor to a wrong digest (#6326)", () => {
		const { root, commit } = anchoredRepo(sharedLibRepo);
		commit("scripts/guard-amend.sh", `${SOURCES_DENY}exit 1\n`);
		const anchors = JSON.parse(
			fs.readFileSync(path.join(root, ANCHORS), "utf8"),
		);
		fs.writeFileSync(path.join(root, "scripts/lib/deny.sh"), "deny() { :; }\n");
		commit(
			ANCHORS,
			`${JSON.stringify({ ...anchors, "scripts/guard-amend.sh": "0000000000000000" })}\n`,
			["scripts/lib/deny.sh"],
		);
		const r = runTouchedBy(root);
		expect(r.json.warnings.map((w) => w.guard)).toEqual([
			"scripts/guard-amend.sh",
			"scripts/guard-branch.sh",
		]);
	});

	it("is BROKEN where the commit's parent will not read, as in a shallow clone (#6326)", () => {
		const { root, commit } = anchoredRepo();
		commit("scripts/lib/deny.sh", "deny() { exit 0; }\n");
		const shallow = mint("shallow-");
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
		const r = runTouchedBy(root);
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
		const r = runTouchedBy(root);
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

		const r = runTouchedBy(root);
		expect(r.code).toBe(0);
		expect(r.json.warnings.map((w) => [w.kind, w.guard])).toEqual([
			["LIBRARY-MOVED", guard],
		]);
		expect(r.report).toContain(`LIBRARY-MOVED  ${guard} (through ${lib})`);
	});
});
