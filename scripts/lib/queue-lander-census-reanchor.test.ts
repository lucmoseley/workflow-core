// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { BASELINE, LIB_CORE } from "./check-instruction-surface-testkit.ts";
import { commitAt, git, work } from "./lander-testkit.ts";
import {
	captureStderr,
	checkerIn,
	installCensusSandbox,
	label,
	mergeTwo,
	ROOT_ARG,
	rowAt,
	seededCensus,
} from "./queue-lander-census-testkit.ts";

installCensusSandbox();

describe("the lander's census re-anchor (#7775)", () => {
	afterEach(() => vi.restoreAllMocks());

	it("re-anchors in the batch a row whose payloads a lib change left printing the same", () => {
		const seed = seededCensus();
		const was = rowAt(seed);
		const a = commitAt("a", seed, () =>
			label('["List what you tried, ", word].join("")'),
		);
		const b = commitAt("b", seed);

		const sha = mergeTwo(seed, a, b);

		expect(git(work, "log", "-1", "--format=%s", sha)).toMatch(
			/^Re-anchor census rows whose payloads replay unchanged or reworded at [0-9a-f]{9}$/,
		);
		const replayed = git(work, "rev-parse", `${sha}^`);
		const now = rowAt(sha);
		expect(now.digest).not.toBe(was.digest);
		expect(now.anchoredAt).toBe(replayed);
		expect(now.source).toBe(`replay @${replayed.slice(0, 9)}`);
		expect(now.verdict).toBe(was.verdict);
		expect(now.ownDigest).toBe(was.ownDigest);
		expect(git(work, "diff", "--name-only", replayed, sha)).toBe(BASELINE);
	});

	it("re-anchors and marks reworded a row whose payloads a lib change reworded (#8179)", () => {
		const seed = seededCensus();
		const was = rowAt(seed);
		const a = commitAt("a", seed, () => label('"Say what you tried, " + word'));
		const b = commitAt("b", seed);

		const sha = mergeTwo(seed, a, b);

		const replayed = git(work, "rev-parse", `${sha}^`);
		const now = rowAt(sha);
		expect(now.anchoredAt).toBe(replayed);
		expect(now.source).toBe(`reworded @${replayed.slice(0, 9)}`);
		expect(now.verdict).toBe(was.verdict);
		expect(now.ownDigest).toBe(was.ownDigest);
	});

	it("runs the step under a batch checker that predates the reworded split (#8179)", () => {
		const seed = seededCensus();
		const filed: string[] = [];
		const oldChecker = `${ROOT_ARG}const flags = process.argv.slice(2).filter((a, i, all) => a.startsWith("--") && all[i - 1] !== "--root" && a !== "--root");
if (flags.join(" ") !== "--reanchor-replayed") {
	process.stderr.write("unknown flag: " + flags.join(" ") + "\\n");
	process.exit(2);
}
const file = path.join(root, ${JSON.stringify(BASELINE)});
const live = JSON.parse(fs.readFileSync(file, "utf8"));
const at = require("node:child_process").execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
const row = live.guards[${JSON.stringify(LIB_CORE)}];
row.anchoredAt = at;
row.source = "replay @" + at.slice(0, 9);
fs.writeFileSync(file, JSON.stringify(live, null, "\\t"));
process.stderr.write("OK: re-anchored 1 census row(s) at " + at.slice(0, 9) + " on an unchanged replay; none stays expired.\\n");
`;
		const a = commitAt("a", seed, () => {
			label('"Say what you tried, " + word');
			checkerIn(oldChecker)();
		});
		const b = commitAt("b", seed);
		const logged = captureStderr();

		const sha = mergeTwo(seed, a, b, {
			failsOpen: (found) => {
				filed.push(...found.map((f) => f.rel));
				return [];
			},
		});

		expect(git(work, "log", "-1", "--format=%s", sha), logged()).toMatch(
			/^Re-anchor census rows whose payloads replay unchanged or reworded at [0-9a-f]{9}$/,
		);
		const replayed = git(work, "rev-parse", `${sha}^`);
		expect(rowAt(sha)).toEqual({
			...rowAt(seed),
			anchoredAt: replayed,
			source: `replay @${replayed.slice(0, 9)}`,
		});
		expect(logged()).toContain(
			`queue-lander: census replay at ${replayed.slice(0, 9)}: OK: re-anchored 1 census row(s) at ${replayed.slice(0, 9)} on an unchanged replay; none stays expired.`,
		);
		expect(filed).toEqual([]);
	});
});
