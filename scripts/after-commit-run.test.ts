// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildHookedRepo,
	heard,
	ONE_RUN_MS,
	ROOT,
	tmp,
} from "./lib/after-commit-testkit.ts";
import { copyRequireClosure } from "./lib/require-closure-testkit.ts";

describe("the after-commit run the post-commit hook starts", () => {
	it(
		"lets the commit return first, with the synchronous steps done, and hands its notice over once",
		async () => {
			const repo = buildHookedRepo();

			const r = repo.commit();

			expect(r.status).toBe(0);
			expect(r.stderr).toContain("1 commit not pushed to origin/main.");
			await repo.started(r.sha);
			expect(repo.bash()).toBe("");
			repo.open();
			const said = await heard(repo.bash, "WARN: stub drift");
			expect(said).toContain(`After-commit report on ${r.sha.slice(0, 9)}:`);
			expect(repo.bash()).toBe("");
		},
		ONE_RUN_MS,
	);

	it.each([
		["txt", false],
		["ts", true],
	] as const)(
		"records a notice naming the armed steps where the run cannot start, for a .%s commit",
		(ext, typecheck) => {
			const plugin = tmp("after-commit-plugin-");
			copyRequireClosure(plugin, ROOT, [
				"scripts/post-commit-dispatch.js",
				"scripts/lib/after-commit-rows.mts",
			]);
			fs.rmSync(path.join(plugin, "scripts", "lib", "after-commit-start.mts"), {
				force: true,
			});
			const repo = buildHookedRepo({ pluginRoot: plugin });

			const r = repo.commit({ ext });

			expect(r.status).toBe(0);
			const said = repo.bash();
			expect(said).toContain("could not start");
			expect(said).toContain("user-settings-drift, code-standards did not run");
			expect(said.includes("typecheck")).toBe(typecheck);
			expect(repo.bash()).toBe("");
		},
	);

	it(
		"runs in the foreground and prints, recording nothing, for a commit with no session id",
		() => {
			const repo = buildHookedRepo({ sid: "" });
			repo.open();

			const r = repo.commit();

			expect(r.status).toBe(0);
			expect(r.stdout + r.stderr).toContain("WARN: stub drift");
			expect(repo.readRun()).toBeNull();
			expect(repo.bash()).toBe("");
		},
		ONE_RUN_MS,
	);
});
