// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BASELINE } from "./check-instruction-surface-testkit.ts";
import { commitAt, git, stubHooks, tmp, work } from "./lander-testkit.ts";
import {
	captureStderr,
	checkerIn,
	installCensusSandbox,
	label,
	mergeTwo,
	REAL_CHECKER,
	ROOT_ARG,
	readSeedSha,
	rowAt,
} from "./queue-lander-census-testkit.ts";
import { escapeRe } from "./regex-group.mts";

installCensusSandbox();

describe("the lander's census re-anchor (#7775)", () => {
	it("leaves the anchors file as merged where the census step fails, saying why (#8179)", () => {
		const seed = readSeedSha();
		const atGate = path.join(tmp, "anchors-at-gate");
		stubHooks(
			["pre-commit"],
			`case "$*" in --gates=all | "") cp ${BASELINE} '${atGate}' ;; esac\n`,
		);
		const a = commitAt(
			"a",
			seed,
			checkerIn(
				`${ROOT_ARG}fs.writeFileSync(path.join(root, ${JSON.stringify(BASELINE)}), "{ half-written");\nprocess.stderr.write("BROKEN: the replay died mid-write\\n");\nprocess.exit(2);\n`,
			),
		);
		const b = commitAt("b", seed);
		const logged = captureStderr();

		const sha = mergeTwo(seed, a, b);

		expect(git(work, "log", "-1", "--format=%s", sha)).not.toMatch(
			/^Re-anchor census rows/,
		);
		const merged = git(work, "show", `${seed}:${BASELINE}`);
		expect(git(work, "show", `${sha}:${BASELINE}`)).toBe(merged);
		expect(fs.readFileSync(atGate, "utf8").trim()).toBe(merged.trim());
		expect(logged()).toMatch(
			/^queue-lander: census replay at [0-9a-f]{9}: .*exit.*2.*, so no row is re-anchored: BROKEN: the replay died mid-write$/m,
		);
	});

	it("restores the anchors file where the re-anchor commit fails, saying why (#8179)", () => {
		const seed = readSeedSha();
		const atGate = path.join(tmp, "anchors-at-gate");
		stubHooks(
			["pre-commit"],
			`case "$*" in --gates=all | "") cp ${BASELINE} '${atGate}' ;; esac\n`,
		);
		const a = commitAt("a", seed, () => {
			label('"Say what you tried, " + word');
			checkerIn(
				`require("node:child_process").execFileSync("git", ["config", "commit.gpgSign", "true"]);\nrequire("node:child_process").execFileSync("git", ["config", "gpg.program", "false"]);\n${REAL_CHECKER}`,
			)();
		});
		const b = commitAt("b", seed);
		const logged = captureStderr();

		const sha = mergeTwo(seed, a, b);

		expect(git(work, "log", "-1", "--format=%s", sha)).not.toMatch(
			/^Re-anchor census rows/,
		);
		const merged = git(work, "show", `${seed}:${BASELINE}`);
		expect(git(work, "show", `${sha}:${BASELINE}`)).toBe(merged);
		expect(fs.readFileSync(atGate, "utf8").trim()).toBe(merged.trim());
		expect(logged()).toMatch(
			new RegExp(
				`^queue-lander: census re-anchor at [0-9a-f]{9} not committed, so ${escapeRe(BASELINE)} is restored: Command failed: git -c core.hooksPath=/dev/null commit[\\s\\S]*gpg failed to sign`,
				"m",
			),
		);
	});

	it("lands the batch where filing a row that fails open fails, saying so (#8179)", () => {
		const seed = readSeedSha();
		const a = commitAt("a", seed, () => label('""'));
		const b = commitAt("b", seed);
		const logged = captureStderr();

		const sha = mergeTwo(seed, a, b, {
			failsOpen: () => {
				throw new Error("the tracker is down");
			},
		});

		expect(rowAt(sha)).toEqual(rowAt(seed));
		expect(logged()).toMatch(
			/^queue-lander: census replay at [0-9a-f]{9} found 1 row\(s\) failing open, and filing them failed: the tracker is down$/m,
		);
	});
});
