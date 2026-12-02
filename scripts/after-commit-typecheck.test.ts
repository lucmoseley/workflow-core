// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { TYPECHECK_ROW } from "./lib/after-commit-notice-host.mts";
import {
	buildHookedRepo,
	heard,
	ONE_RUN_MS,
	RED_LINE,
	ROOT,
	SETTLE_MS,
	tmp,
	writeTypecheck,
} from "./lib/after-commit-testkit.ts";
import { readText } from "./lib/file-read.js";
import { chargeMb } from "./lib/launch-charge.js";
import { writePsStub } from "./lib/ps-stub.ts";
import { rungMb } from "./lib/suite-ladder.js";
import { CONFIG_PATH } from "./lib/workflow-core-config.js";

const TSC_HOLDER_PID = 4242;
// guess, #6226: room past the rung, so only the held slot can hold the type-check
const AMPLE_MARGIN_MB = 1024;
const TSC_PEAK_MB = chargeMb({ kind: "tsc" });
const AMPLE_MB = rungMb(TSC_PEAK_MB) + AMPLE_MARGIN_MB;

describe("the after-commit type-check (#6226)", () => {
	it(
		"hands a RED type-check of the committed tree over on the next Bash answer, owed at Stop until then",
		async () => {
			const repo = buildHookedRepo({
				typecheck: `echo "${RED_LINE}"; exit 1`,
			});
			repo.open();

			const r = await repo.commitAndStart({ ext: "js" });
			await repo.finished(r.sha);

			const record = fs.readFileSync(repo.redFile, "utf8");
			const owed = repo.stop()?.reason ?? "";
			expect(owed).toContain("after-commit type-check ran RED at");
			expect(owed).toContain(RED_LINE);
			fs.writeFileSync(repo.redFile, record);
			const said = await heard(repo.bash, "after-commit type-check ran RED at");
			expect(said).toContain(RED_LINE);
			expect(repo.stop()).toBeNull();
		},
		ONE_RUN_MS,
	);

	it(
		"voices a committed config that does not parse rather than skip the type-check silently (#6335)",
		async () => {
			const repo = buildHookedRepo();
			const config = path.join(repo.root, CONFIG_PATH);
			fs.mkdirSync(path.dirname(config), { recursive: true });
			fs.writeFileSync(config, "{ not json");
			repo.git("add", CONFIG_PATH);
			repo.open();

			const r = await repo.commitAndStart({ ext: "js" });
			await repo.finished(r.sha);

			const said = await heard(
				repo.bash,
				"the committed config could not be read",
			);
			expect(said).toContain(`${CONFIG_PATH} at ${r.sha} does not parse`);
		},
		ONE_RUN_MS,
	);

	it(
		"stays silent on a commit whose config declares no type-check",
		async () => {
			const repo = buildHookedRepo();
			const config = path.join(repo.root, CONFIG_PATH);
			fs.mkdirSync(path.dirname(config), { recursive: true });
			fs.writeFileSync(config, JSON.stringify({ commands: {} }));
			repo.git("add", CONFIG_PATH);
			repo.open();

			const r = await repo.commitAndStart({ ext: "js" });
			await repo.finished(r.sha);

			expect(repo.bash()).not.toContain("type-check");
			expect(fs.existsSync(repo.redFile)).toBe(false);
		},
		ONE_RUN_MS,
	);

	it(
		"runs the type-check the commit declares when the worktree's config changes mid-run (#6295)",
		async () => {
			const repo = buildHookedRepo({
				typecheck: `echo "${RED_LINE}"; exit 1`,
				heldChecker: true,
			});

			const r = repo.commit({ ext: "js" });
			await repo.started(r.sha);
			const progress = readText(repo.readRun()?.ledger ?? "");
			if (progress.state !== "read") throw new Error("no run ledger to read");
			expect(progress.data).not.toContain(`ran ${TYPECHECK_ROW}`);
			writeTypecheck(repo.root, "true");
			repo.open();
			await repo.finished(r.sha);

			expect(fs.readFileSync(repo.redFile, "utf8")).toContain(RED_LINE);
		},
		ONE_RUN_MS,
	);

	it(
		"holds the type-check while another tsc holds the slot, rather than run or skip it",
		async () => {
			const queue = path.join(ROOT, "scripts", "queue-run.js");
			const holder = tmp("after-commit-slot-");
			const ran = path.join(holder, "ran");
			const said = path.join(holder, "said");
			fs.writeFileSync(said, "");
			const ps = writePsStub(
				holder,
				[`${TSC_HOLDER_PID} node /r/node_modules/.bin/tsc --noEmit`],
				{ name: "ps-tsc" },
			);
			const meminfo = path.join(holder, "meminfo");
			fs.writeFileSync(meminfo, `MemAvailable:    ${AMPLE_MB * 1024} kB\n`);
			const repo = buildHookedRepo({
				typecheck: `node ${queue} --tsc -- sh -c 'touch "$TC_RAN"' 2>"$TC_SAID"`,
				extraEnv: {
					WFC_PS: ps,
					WFC_MEMINFO: meminfo,
					TMPDIR: holder,
					TC_RAN: ran,
					TC_SAID: said,
				},
			});
			repo.open();

			const r = await repo.commitAndStart({ ext: "js" });
			await repo.started(r.sha);
			await vi.waitFor(
				() =>
					expect(fs.readFileSync(said, "utf8")).toContain(
						`held on the count cap, PID ${TSC_HOLDER_PID}`,
					),
				{ timeout: SETTLE_MS },
			);

			expect(fs.existsSync(ran)).toBe(false);
			expect(repo.readRun()?.commit).toBe(r.sha);
		},
		ONE_RUN_MS,
	);
});
