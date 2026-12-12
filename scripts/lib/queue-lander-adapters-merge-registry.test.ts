// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildInto,
	buildOwnClaimsEnv,
	hooksWiring,
	region,
	reviewIn,
	SELF_PLUGIN_HOOKS,
} from "./guard-registry-testkit.ts";
import {
	commit,
	commitAt,
	commitWithoutCheckout,
	git,
	landerSandbox,
	work,
} from "./lander-testkit.ts";
import {
	buildMember,
	PAIR_GUARD,
	realRegistryGit,
	STALE_ROW,
	stubGatedGit,
} from "./queue-lander-adapters-testkit.ts";

landerSandbox({ coreHost: true });

describe("merging a batch", () => {
	describe("a batch tree judged whole on its guard-registry faults (#4807)", () => {
		const staleMain = () => {
			buildInto(work, {
				claude: region(
					"- Pairs hold. **Enforced** (#4807): `scripts/guard-pair.sh` denies it.",
				),
				files: {
					[PAIR_GUARD]: "#!/bin/sh\nexit 2\n",
					[SELF_PLUGIN_HOOKS]: hooksWiring(PAIR_GUARD),
				},
			});
			reviewIn(work, [PAIR_GUARD], buildOwnClaimsEnv(work));
			commit("registry");
			fs.writeFileSync(path.join(work, PAIR_GUARD), "#!/bin/sh\nexit 3\n");
			const main = commit("expire the row");
			git(work, "push", "-q", "origin", `${main}:main`);
			return main;
		};

		it("holds a lone member whose only stale row main holds too as stale-base, naming the row, off the real checker", () => {
			const main = staleMain();
			const a = commitWithoutCheckout("a", main);

			const r = realRegistryGit().mergeMembers(main, [
				buildMember("a", a),
			]).result;
			expect(r.kind).toBe("stale-base");
			if (r.kind !== "stale-base") return;
			expect(r.onto).toBe(main);
			expect(r.rows).toEqual([expect.stringContaining(PAIR_GUARD)]);
		});

		describe("off a seeded reading of each tree's faults (#7334)", () => {
			const faultsFile = "registry-faults.json";
			const readRegistry = (sha: string) =>
				git(work, "ls-tree", "--name-only", sha, faultsFile) === ""
					? { outcome: "PASS", findings: [] }
					: JSON.parse(git(work, "show", `${sha}:${faultsFile}`));
			const writeFaults =
				(...findings: unknown[]) =>
				() =>
					fs.writeFileSync(
						path.join(work, faultsFile),
						JSON.stringify({ outcome: "FAIL", findings }),
					);
			const seededMain = () =>
				commitAt(
					"expire the row",
					git(work, "rev-parse", "HEAD"),
					writeFaults(STALE_ROW),
				);

			it("holds a merged batch whose only stale row main holds too as stale-base, naming the row", () => {
				const main = seededMain();
				const a = commitWithoutCheckout("a", main);
				const b = commitWithoutCheckout("b", main);

				const r = stubGatedGit({ readRegistry }).mergeMembers(main, [
					buildMember("a", a),
					buildMember("b", b),
				]).result;
				expect(r.kind).toBe("stale-base");
				if (r.kind !== "stale-base") return;
				expect(r.onto).toBe(main);
				expect(r.rows).toEqual([expect.stringContaining(PAIR_GUARD)]);
			});

			it("refuses a batch adding a stale row a clean main lacks, naming its member", () => {
				const clean = git(work, "rev-parse", "HEAD");
				const a = commitAt("a", clean, writeFaults(STALE_ROW));

				const r = stubGatedGit({ readRegistry }).mergeMembers(clean, [
					buildMember("a", a),
				]).result;
				expect(r).toMatchObject({ kind: "refused", name: "a" });
				expect(r.kind === "refused" && r.reason).toContain(PAIR_GUARD);
			});

			it("merges a batch carrying the re-anchor", () => {
				const main = seededMain();
				const fix = commitAt("fix", main, () =>
					fs.rmSync(path.join(work, faultsFile)),
				);

				expect(
					stubGatedGit({ readRegistry }).mergeMembers(main, [
						buildMember("fix", fix),
					]).result,
				).toEqual({
					kind: "merged",
					sha: fix,
				});
			});
		});
	});
});
