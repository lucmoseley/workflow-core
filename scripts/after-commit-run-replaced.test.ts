// @vitest-environment node

import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
	buildHookedRepo,
	heard,
	ONE_RUN_MS,
	SETTLE_MS,
	STUB_STANDARDS,
	TWO_RUNS_MS,
	UNTIL_GATE,
} from "./lib/after-commit-testkit.ts";
import { readText } from "./lib/file-read.js";
import { waitUntil } from "./lib/wait-for.ts";

describe("the after-commit run and a later commit", () => {
	it(
		"ends the older run when a newer commit's starts, the older saying which steps did not run",
		async () => {
			const repo = buildHookedRepo();
			const first = await repo.commitAndStart();
			await repo.started(first.sha);

			const second = await repo.commitAndStart();
			await repo.started(second.sha);

			const replaced = await heard(repo.bash, "did not finish");
			expect(replaced).toContain(first.sha.slice(0, 9));
			expect(replaced).toContain("code-standards");
			expect(replaced).toContain(
				`the run for the newer commit ${second.sha.slice(0, 9)} replaced it`,
			);
			repo.open();
			await heard(
				repo.bash,
				`After-commit report on ${second.sha.slice(0, 9)}:`,
			);
		},
		TWO_RUNS_MS,
	);

	it(
		"names a type-check a newer commit stopped as not run, never as RED",
		async () => {
			const repo = buildHookedRepo({ typecheck: UNTIL_GATE });
			const first = await repo.commitAndStart({ ext: "ts" });
			await repo.started(first.sha);
			const progress = repo.readRun()?.ledger ?? "";
			await waitUntil(
				"the first run to finish guard-registry",
				() => {
					const got = readText(progress);
					expect(got.state === "read" ? got.data : "").toContain(
						"ran guard-registry",
					);
				},
				{ timeoutMs: SETTLE_MS },
			);

			const second = await repo.commitAndStart();
			await repo.started(second.sha);

			const replaced = await heard(
				repo.bash,
				`${first.sha.slice(0, 9)} did not finish`,
			);
			expect(replaced).toContain("typecheck");
			expect(replaced).toContain(
				`the run for the newer commit ${second.sha.slice(0, 9)} replaced it`,
			);
			expect(fs.existsSync(repo.redFile)).toBe(false);
			repo.open();
		},
		TWO_RUNS_MS,
	);

	it(
		"judges the commit it was started for, though a later commit moves HEAD before it reads",
		async () => {
			const repo = buildHookedRepo({ standards: STUB_STANDARDS });
			const base = repo.head();
			const first = await repo.commitAndStart();
			await repo.started(first.sha);

			repo.commit({ hooked: false });
			repo.open();

			const said = await heard(repo.bash, "WARN: touching");
			expect(said).toContain(
				`After-commit report on ${first.sha.slice(0, 9)}:`,
			);
			expect(said).toContain(`WARN: touching --touching ${base} --warn`);
		},
		ONE_RUN_MS,
	);
});
