// @vitest-environment node
import { createRequire } from "node:module";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	asAdopter,
	commitWithoutCheckout,
	git,
	landerSandbox,
	tmp,
	work,
} from "./lander-testkit.ts";
import {
	buildMember,
	realRegistryGit,
	STALE_ROW,
	stubCoreScript,
} from "./queue-lander-adapters-testkit.ts";
import { restoreStderr, spyStderr } from "./write-fd-testkit.ts";

// #4485
const require = createRequire(__filename);
const {
	TransientFault,
}: typeof import("./queue-lander.js") = require("./queue-lander.js");

landerSandbox({ coreHost: true });

describe("merging a batch", () => {
	describe("a batch tree judged whole on its guard-registry faults (#4807)", () => {
		describe("off a checker that gives no reading (#4904)", () => {
			const core = () => path.join(tmp, "plugin");
			const checker = (body: string) =>
				stubCoreScript(core(), "scripts/check-guard-registry.js", body);
			const envelope = (outcome: string) =>
				`process.stdout.write(${JSON.stringify(JSON.stringify({ outcome, summary: `${outcome}: stub` }))});\n`;
			beforeEach(() => {
				asAdopter();
				vi.stubEnv("WORKFLOW_CORE_DIR", core());
			});

			it("merges a batch whose stale row its checker SKIPped, saying so, as a SKIP gates nothing (mantahostels#155)", () => {
				const main = git(work, "rev-parse", "HEAD");
				const a = commitWithoutCheckout("a", main);
				checker(
					`process.stdout.write(${JSON.stringify(JSON.stringify({ outcome: "SKIP", summary: "SKIP: stub", findings: [STALE_ROW] }))});\n`,
				);
				const stderr = spyStderr();
				try {
					expect(
						realRegistryGit().mergeMembers(main, [buildMember("a", a)]).result,
					).toEqual({
						kind: "merged",
						sha: a,
					});
				} finally {
					restoreStderr();
				}
				expect(stderr.mock.calls.join("")).toMatch(
					new RegExp(
						`check-guard-registry\\.js over ${a.slice(0, 7)}[0-9a-f]* skipped, so no guard-registry fault was judged: SKIP: stub`,
					),
				);
			});

			it("throws a plain error, naming the commit, on a BROKEN envelope and on output that is no envelope", () => {
				const main = git(work, "rev-parse", "HEAD");
				const a = commitWithoutCheckout("a", main);
				const g = realRegistryGit();
				const fault = () => {
					try {
						g.mergeMembers(main, [buildMember("a", a)]);
					} catch (err) {
						expect(err).not.toBeInstanceOf(TransientFault);
						return String(err);
					}
					return "no throw";
				};

				checker(envelope("BROKEN"));
				expect(fault()).toMatch(
					new RegExp(
						`check-guard-registry\\.js over ${a.slice(0, 7)}[0-9a-f]* could not judge it: BROKEN: stub$`,
					),
				);
				checker("process.stderr.write('boom\\n'); process.exit(2);\n");
				expect(fault()).toMatch(/gave no --json envelope \(exit 2\): boom$/);
			});

			it("throws a TransientFault where the checker outruns the merge timeout", () => {
				const main = git(work, "rev-parse", "HEAD");
				const a = commitWithoutCheckout("a", main);
				checker("setTimeout(() => {}, 60_000);\n");

				// #4485 guess
				let thrown: unknown;
				try {
					realRegistryGit({ mergeTimeoutMs: 3000 }).mergeMembers(main, [
						buildMember("a", a),
					]);
				} catch (err) {
					thrown = err;
				}
				expect(thrown).toBeInstanceOf(TransientFault);
				expect(String(thrown)).toContain("timed out after 3 s");
			});
		});
	});
});
