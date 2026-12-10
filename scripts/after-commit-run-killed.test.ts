// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
	buildHookedRepo,
	heard,
	ONE_RUN_MS,
	TWO_RUNS_MS,
	UNTIL_GATE,
} from "./lib/after-commit-testkit.ts";
import { readText } from "./lib/file-read.js";
import { waitUntil } from "./lib/wait-for.ts";

describe("the after-commit run a signal ends", () => {
	it(
		"names a type-check a signal from outside stopped as not run, though the run itself finished (#6219)",
		async () => {
			const repo = buildHookedRepo({ typecheck: "kill -KILL $$" });
			repo.open();

			const r = await repo.commitAndStart({ ext: "ts" });

			const said = await heard(
				repo.bash,
				`${r.sha.slice(0, 9)} did not finish`,
			);
			expect(said).toContain(
				"typecheck did not run — a signal stopped typecheck's own process",
			);
			expect(fs.existsSync(repo.redFile)).toBe(false);
		},
		ONE_RUN_MS,
	);

	it.each([
		["txt", false],
		["ts", true],
	] as const)(
		"names only the armed steps an older run did not finish where it was found dead, for a .%s commit",
		async (ext, typecheck) => {
			const repo = buildHookedRepo({ typecheck: UNTIL_GATE });
			const first = await repo.commitAndStart({ ext });
			await repo.started(first.sha);
			const pid = repo.readRun()?.pid ?? 0;
			spawnSync("kill", ["-KILL", "--", `-${pid}`]);
			await waitUntil("the killed run's process to be gone", () => {
				const cmdline = readText(`/proc/${pid}/cmdline`);
				expect(
					cmdline.state === "read" && cmdline.data.includes("after-commit-run"),
				).toBe(false);
			});

			await repo.commitAndStart();

			const said = await heard(
				repo.bash,
				`${first.sha.slice(0, 9)} did not finish`,
			);
			expect(said).toContain(
				"user-settings-drift, code-standards did not run — it ended before it finished",
			);
			expect(said.includes("typecheck")).toBe(typecheck);
		},
		TWO_RUNS_MS,
	);

	it(
		"reports a SIGKILLed run to its session on the next Bash answer, with no later commit (#6271)",
		async () => {
			const repo = buildHookedRepo();
			const r = await repo.commitAndStart();
			await repo.started(r.sha);
			const pid = repo.readRun()?.pid ?? 0;
			spawnSync("kill", ["-KILL", "--", `-${pid}`]);

			const said = await heard(
				repo.bash,
				`${r.sha.slice(0, 9)} did not finish`,
			);

			expect(said).toContain(
				"user-settings-drift, code-standards did not run — it ended before it finished",
			);
			expect(repo.bash()).toBe("");
		},
		ONE_RUN_MS,
	);
});
