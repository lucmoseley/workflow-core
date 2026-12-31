// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildHookedRepo,
	heard,
	ONE_RUN_MS,
	SETTLE_MS,
	STUB_STANDARDS,
	tmp,
	TWO_RUNS_MS,
	UNTIL_GATE,
} from "./lib/after-commit-testkit.ts";
import { readText } from "./lib/file-read.js";
import { waitUntil } from "./lib/wait-for.ts";

const NO_TREE = "could not materialise a tree";

function buildRepoWithTar(body: string) {
	const bin = tmp("after-commit-tar-");
	fs.writeFileSync(path.join(bin, "tar"), `#!/bin/sh\n${body}\n`, {
		mode: 0o755,
	});
	const held = path.join(bin, "held");
	const repo = buildHookedRepo({
		extraEnv: {
			PATH: `${bin}${path.delimiter}${process.env.PATH}`,
			TAR_HELD: held,
		},
	});
	return { repo, held };
}

const HELD_TAR = `if [ ! -e "$TAR_HELD" ]; then : >"$TAR_HELD"; exec sleep 60; fi
PATH="\${PATH#*:}" exec tar "$@"`;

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
		"reports no fault for a child its own replacement signalled",
		async () => {
			const { repo, held } = buildRepoWithTar(HELD_TAR);
			const first = await repo.commitAndStart();
			await repo.started(first.sha);
			await waitUntil(
				"the first run to be unpacking its tree",
				() => expect(fs.existsSync(held)).toBe(true),
				{ timeoutMs: SETTLE_MS },
			);

			const second = await repo.commitAndStart();
			await repo.started(second.sha);

			const replaced = await heard(
				repo.bash,
				`${first.sha.slice(0, 9)} did not finish`,
			);
			expect(replaced).toContain("new-shared-faults");
			expect(replaced).toContain(
				`the run for the newer commit ${second.sha.slice(0, 9)} replaced it`,
			);
			expect(replaced).not.toContain(NO_TREE);
			repo.open();
		},
		TWO_RUNS_MS,
	);

	it(
		"still reports a tar that fails in a run nothing replaced",
		async () => {
			const { repo } = buildRepoWithTar("exit 1");
			await repo.commitAndStart();
			repo.open();

			await heard(repo.bash, NO_TREE);
		},
		ONE_RUN_MS,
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
