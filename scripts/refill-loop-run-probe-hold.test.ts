// @vitest-environment node
// full-sweep-only: #5528
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { keptSpawn } from "./lib/kept-spawn.js";
import { noop } from "./lib/noop.js";
import {
	at,
	buildLoopEnv,
	dir,
	readLines,
	refillSandbox,
	repo,
	scripts,
} from "./lib/refill-loop-run-testkit.ts";
import { createPanel } from "./lib/refill-panel.js";
import {
	breakHead,
	HOLD_ISSUE,
	readFiled,
	readStatus,
	repairHead,
	serveClose,
	stateFile,
	stubFiler,
	tickOnState,
	tickRun,
	writeConfig,
} from "./lib/refill-probe-hold-testkit.ts";

refillSandbox();

describe("a probe hold on the real tick (#3860)", () => {
	beforeEach(() => {
		writeConfig(repo);
		stubFiler();
	});

	const readWaitingRow = async () => {
		const shown = keptSpawn("concurrent").execFileSync(
			process.execPath,
			[path.join(scripts, "refill-loop.js"), "status", "--json"],
			{ cwd: dir, env: buildLoopEnv({}), encoding: "utf8" },
		);
		const status = { ...JSON.parse(shown), running: true, crashed: false };
		const answer = async () => ({
			code: 0,
			stdout: JSON.stringify(status),
			stderr: "",
		});
		const panel = createPanel({
			run: answer,
			runBurn: answer,
			now: Date.now,
			resolveTopic: async () => ({ why: "unused" }),
			returnFocus: answer,
			height: () => 200,
			columns: () => 200,
			onChange: noop,
		});
		await panel.refreshStatus();
		return panel.buildViewRows()[3]?.text;
	};

	it("names the probe hold on the panel's waiting row, never no ticket ready (#4736)", async () => {
		breakHead();
		let waiting: string | undefined;

		await tickRun(serveClose().gh, {}, async () => {
			waiting = await readWaitingRow();
		});

		expect(waiting).toMatch(
			new RegExp(`^Probe hold: repo #${HOLD_ISSUE}, held \\d+m$`),
		);
		expect(waiting).not.toContain("No ticket ready");
	});

	it("stops launches within a tick of a broken .git, and the tick after its repair clears it, closes its issue and launches", async () => {
		const close = serveClose();
		breakHead();

		const broken = await tickRun(close.gh);

		expect(broken.status).toBe(0);
		expect(broken.stdout).toContain(`probe failed in ${repo}: fetch origin:`);
		expect(broken.stdout).toContain("repo hold raised: probe in");
		expect(fs.existsSync(at("dispatches"))).toBe(false);
		expect(await readStatus()).toMatch(
			new RegExp(`probe repo: .*issue #${HOLD_ISSUE}, .*stops launches: yes`),
		);
		const filed = readFiled();
		expect(filed).toHaveLength(1);
		expect(filed[0]?.args).toContain("takes:triage");
		expect(filed[0]?.body).toContain(`main checkout \`${repo}\``);
		expect(filed[0]?.body).toContain("resolve main:");
		expect(filed[0]?.body).not.toContain("resolve main: names no commit");

		repairHead();
		const repaired = await tickRun(close.gh);

		expect(repaired.status).toBe(0);
		expect(repaired.stdout).toContain("repo hold cleared: probe in");
		expect(repaired.stdout).not.toContain("could not close");
		expect(readLines(at("dispatches"))).toEqual(["opus /implement 5"]);
		expect(await readStatus()).toContain("holds:     none open");
		expect(readFiled()).toHaveLength(1);
	});

	it("records a failed probe in the loop's state, and drops it the tick the probe passes (#3903)", async () => {
		const readState = () => JSON.parse(fs.readFileSync(stateFile(), "utf8"));
		fs.writeFileSync(at("repo-holds"), "a file, not a directory\n");
		breakHead();

		const failed = await tickRun(serveClose().gh);

		expect(failed.status).toBe(0);
		expect(failed.stdout).toContain(`repo hold probe in ${repo}: not kept:`);
		expect(readState().probeBrokenRoots).toEqual([repo]);

		repairHead();
		fs.writeFileSync(
			stateFile(),
			JSON.stringify({ ...readState(), lastTick: null }),
		);
		expect((await tickOnState(serveClose().gh)).status).toBe(0);
		expect(readState().probeBrokenRoots).toEqual([]);
	});
});
