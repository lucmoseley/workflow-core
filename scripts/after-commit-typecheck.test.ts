// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { TYPECHECK_ROW } from "./lib/after-commit-notice-host.mts";
import { armedRows } from "./lib/after-commit-rows.mts";
import {
	buildHookedRepo,
	heard,
	ONE_RUN_MS,
	RED_LINE,
	ROOT,
	SETTLE_MS,
	tmp,
	writeConfig,
	writeTypecheck,
} from "./lib/after-commit-testkit.ts";
import { readText } from "./lib/file-read.js";
import { readJsonl } from "./lib/jsonl.js";
import { chargeMb } from "./lib/launch-charge.js";
import { buildHookEnv, runAfterCommit } from "./lib/post-commit-testkit.ts";
import {
	buildTempRepo,
	registerTempCleanup,
} from "./lib/precommit-gate-harness.js";
import { writePsStub } from "./lib/ps-stub.ts";
import { queueExitLogPath, tscSeedLogPath } from "./lib/queue-exit-log.js";
import { signalStatus } from "./lib/signal-status.js";
import { rungMb } from "./lib/suite-ladder.js";
import { SUITE_NOT_RUN_EXIT } from "./lib/suite-output.js";
import { waitUntil } from "./lib/wait-for.ts";
import { CONFIG_PATH } from "./lib/workflow-core-config.js";

const TSC_HOLDER_PID = 4242;
// guess, #6226: room past the rung, so only the held slot can hold the type-check
const AMPLE_MARGIN_MB = 1024;
const TSC_PEAK_MB = chargeMb({ kind: "tsc" });
const AMPLE_MB = rungMb(TSC_PEAK_MB) + AMPLE_MARGIN_MB;
const temps = registerTempCleanup();
const RED_TYPECHECK = `echo "${RED_LINE}"; exit 1`;

function commitWithConfig(config: string | undefined) {
	const repo = buildTempRepo("after-commit-typecheck-", temps);
	if (config !== undefined) writeConfig(repo.root, config);
	fs.writeFileSync(path.join(repo.root, "a.js"), "1\n");
	repo.git("add", "-A");
	repo.git("commit", "-q", "-m", "one");
	return {
		root: repo.root,
		sha: repo.git("rev-parse", "HEAD").toString().trim(),
	};
}

const buildHookIo = (root: string) => ({ cwd: root, env: buildHookEnv() });

const runTypecheckRow = (root: string) =>
	runAfterCommit(buildHookIo(root), [TYPECHECK_ROW]);

describe("the after-commit type-check row's committed config", () => {
	it("reports a RED type-check of a sessionless commit as a notice", async () => {
		const { root } = commitWithConfig(
			JSON.stringify({ commands: { typecheck: RED_TYPECHECK } }),
		);
		const r = await runTypecheckRow(root);
		expect(r.stderr).toContain("is RED on the committed tree");
		expect(r.stderr).toContain(RED_LINE);
	});

	it("voices a committed config that does not parse rather than skip the type-check silently (#6335)", async () => {
		const { root, sha } = commitWithConfig("{ not json");
		const r = await runTypecheckRow(root);
		expect(r.stderr).toContain("the committed config could not be read");
		expect(r.stderr).toContain(`${CONFIG_PATH} at ${sha} does not parse`);
	});

	it("logs the seed outcome of a type-check that runs outside queue-run.js --tsc (#7499)", async () => {
		const { root } = commitWithConfig(
			JSON.stringify({ commands: { typecheck: "true" } }),
		);
		await runTypecheckRow(root);
		expect(readJsonl(tscSeedLogPath(root) as string)?.rows).toEqual([
			expect.objectContaining({
				reason: "opened",
				kind: "tsc",
				background: true,
				seed: "no entry",
				warm: false,
			}),
		]);
	});

	it("logs an unqueued type-check refused before it ran as refused (#7499)", async () => {
		const { root } = commitWithConfig(
			JSON.stringify({ commands: { typecheck: `exit ${SUITE_NOT_RUN_EXIT}` } }),
		);
		await runTypecheckRow(root);
		expect(readJsonl(tscSeedLogPath(root) as string)?.rows).toEqual([
			expect.objectContaining({ reason: "refused", seed: "no entry" }),
		]);
	});

	it("says an unqueued seed outcome that did not land (#7499)", async () => {
		const { root } = commitWithConfig(
			JSON.stringify({ commands: { typecheck: "true" } }),
		);
		const log = tscSeedLogPath(root) as string;
		fs.mkdirSync(log, { recursive: true });
		expect((await runTypecheckRow(root)).stderr).toContain(
			`not logged to ${log}`,
		);
	});

	it.each([
		["no config", undefined],
		["a config declaring no type-check", JSON.stringify({ commands: {} })],
	])("stays silent on a commit with %s", async (_, config) => {
		const { root, sha } = commitWithConfig(config);
		expect(armedRows(buildHookIo(root), sha).map((row) => row.id)).toContain(
			TYPECHECK_ROW,
		);
		expect(await runTypecheckRow(root)).toEqual({
			exit: 0,
			stdout: "",
			stderr: "",
		});
	});
});

describe("a signal to the after-commit run", () => {
	it("starts no type-check once one has landed while its tree was made, and starts it where none has (#8184)", async () => {
		const { root } = commitWithConfig(
			JSON.stringify({ commands: { typecheck: "touch started" } }),
		);
		const started = path.join(root, "started");
		const runSignalled = async (landing: number | null) => {
			let signal: number | null = null;
			const stopped: string[] = [];
			await runAfterCommit(buildHookIo(root), [TYPECHECK_ROW], {
				interrupted: async () => signal,
				committedTree: () => {
					signal = landing;
					return root;
				},
				stopped: (id) => stopped.push(id),
			});
			return stopped;
		};

		expect(await runSignalled(signalStatus("SIGTERM"))).toEqual([
			TYPECHECK_ROW,
		]);
		expect(fs.existsSync(started)).toBe(false);
		expect(await runSignalled(null)).toEqual([]);
		expect(fs.existsSync(started)).toBe(true);
	});
});

describe("the after-commit type-check (#6226)", () => {
	it(
		"hands a RED type-check of the committed tree over on the next Bash answer, owed at Stop until then",
		async () => {
			const repo = buildHookedRepo({
				typecheck: RED_TYPECHECK,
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
		"runs the type-check the commit declares when the worktree's config changes mid-run (#6295)",
		async () => {
			const repo = buildHookedRepo({
				typecheck: RED_TYPECHECK,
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
			await waitUntil(
				"the count-cap hold to be said",
				() =>
					expect(fs.readFileSync(said, "utf8")).toContain(
						`held on the count cap, PID ${TSC_HOLDER_PID}`,
					),
				{ timeoutMs: SETTLE_MS },
			);

			expect(fs.existsSync(ran)).toBe(false);
			expect(repo.readRun()?.commit).toBe(r.sha);
		},
		ONE_RUN_MS,
	);

	it(
		"marks its queued type-check's exit row background, with its seed outcome (#6384, #7297)",
		async () => {
			const queue = path.join(ROOT, "scripts", "queue-run.js");
			const holder = tmp("after-commit-background-");
			const ps = writePsStub(holder, [], { name: "ps-none" });
			const meminfo = path.join(holder, "meminfo");
			fs.writeFileSync(meminfo, `MemAvailable:    ${AMPLE_MB * 1024} kB\n`);
			const repo = buildHookedRepo({
				typecheck: `node ${queue} --tsc -- true`,
				extraEnv: { WFC_PS: ps, WFC_MEMINFO: meminfo, TMPDIR: holder },
			});
			repo.open();

			const r = await repo.commitAndStart({ ext: "js" });
			await repo.finished(r.sha);

			const log = queueExitLogPath(repo.root);
			if (log === null) throw new Error("no canonical checkout for the log");
			expect(readJsonl(log)?.rows).toEqual([
				expect.objectContaining({
					kind: "tsc",
					background: true,
					seed: "no entry",
				}),
			]);
			expect(fs.existsSync(tscSeedLogPath(repo.root) as string)).toBe(false);
		},
		ONE_RUN_MS,
	);
});
