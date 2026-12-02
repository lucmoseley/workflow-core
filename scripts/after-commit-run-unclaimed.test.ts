// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	brokenRunnerPluginPerFile,
	buildHookedRepo,
	heard,
	ONE_RUN_MS,
	TWO_RUNS_MS,
} from "./lib/after-commit-testkit.ts";

describe("the after-commit run that dies before it claims (#6271)", () => {
	const brokenPlugin = brokenRunnerPluginPerFile();

	it.each([
		["txt", false],
		["ts", true],
	] as const)(
		"names the armed steps where the run dies before it claims, for a .%s commit (#6271)",
		async (ext, typecheck) => {
			const plugin = brokenPlugin();
			const repo = buildHookedRepo({ pluginRoot: plugin, typecheck: "true" });

			const r = repo.commit({ ext });

			expect(r.status).toBe(0);
			const said = await heard(
				repo.bash,
				`${r.sha.slice(0, 9)} did not finish`,
			);
			expect(said).toContain(
				"user-settings-drift, code-standards did not run — it died before it began.\nIts output:\n",
			);
			expect(said).toContain("Error: stub load failure");
			expect(said.includes("typecheck")).toBe(typecheck);
			expect(repo.bash()).toBe("");
		},
		ONE_RUN_MS,
	);

	it(
		"quotes each dead run's own output, where a later commit ran before the reap (#6290)",
		async () => {
			const plugin = brokenPlugin();
			const repo = buildHookedRepo({ pluginRoot: plugin });

			const first = repo.commit();
			const second = repo.commit();

			const said = await heard(
				repo.bash,
				...[first, second].map((r) => `${r.sha.slice(0, 9)} did not finish`),
			);
			const noticeFor = (sha: string) =>
				said
					.split("The after-commit run for ")
					.find((n) => n.startsWith(sha.slice(0, 9))) ?? "";
			for (const r of [first, second])
				expect(noticeFor(r.sha)).toContain(`stub load failure ${r.sha}`);
		},
		TWO_RUNS_MS,
	);

	it(
		"prints a foreground run that dies before it claims, for a commit with no session id (#6271)",
		() => {
			const plugin = brokenPlugin();
			const repo = buildHookedRepo({ pluginRoot: plugin, sid: "" });

			const r = repo.commit();

			expect(r.status).toBe(0);
			expect(r.stdout + r.stderr).toContain("stub load failure");
			expect(r.stdout + r.stderr).toContain(
				"user-settings-drift, code-standards did not run — it died before it began.",
			);
		},
		ONE_RUN_MS,
	);
});
