import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { SUITE_RESTING_MB } from "./admission.js";
import {
	buildIsolatedEnv,
	type ChargedMarker,
	type Gate,
	type HeldRun,
	type Lander,
	SELF,
	type Typecheck,
	writeHostRepo,
	writeLoadavg,
	writeProcRoot,
	writeReapScript,
} from "./admission-testkit.ts";
import { buildWindowsMinute } from "./meminfo-fake.ts";
import { writePsStub } from "./ps-stub.ts";
import { runInProcess } from "./run-in-process.js";
import { shellQuote } from "./sh-quote.mts";

export const FLOOR = 794;

export const rung = (n: 1 | 2 | 3) => SUITE_RESTING_MB[n];

export const SCRIPT = path.resolve(__dirname, "..", "admission.js");
export const HOST_DRAW = {
	sessionMeanMb: 600,
	sessionSigmaMb: 200,
	sessionSkew: 0,
};
export const HELD = FLOOR + 300;
export const PAIR = 106;
export const GROWN = "other@701";
export const mbKb = (mb: number) => mb * 1024;
export const GROWN_PSS = { "701": mbKb(640) };
const SPARE_DIR = "/tmp/x/spare";
export const idleAt = (...pids: string[]) =>
	Object.fromEntries(pids.map((pid) => [pid, SPARE_DIR]));

export let dir: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "admission-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

export const meminfo = (
	mb: number | null,
	swap: { totalMb: number; freeMb: number } | null = null,
) => {
	const p = path.join(dir, "meminfo");
	fs.writeFileSync(
		p,
		`MemTotal:        8114464 kB\nMemFree:          554820 kB\n${
			mb === null ? "" : `MemAvailable: ${mb * 1024} kB\n`
		}${
			swap === null
				? ""
				: `SwapTotal: ${swap.totalMb * 1024} kB\nSwapFree: ${swap.freeMb * 1024} kB\n`
		}`,
	);
	return p;
};

export const ps = (lines: string[], { fails = false } = {}) =>
	writePsStub(dir, lines, { fails });

export const claude = (
	ids: string[] | null,
	{
		raw,
		cwd,
		states = {},
	}: { raw?: string; cwd?: string; states?: Record<string, string> } = {},
) => {
	const p = path.join(dir, "claude");
	if (ids === null && raw === undefined) {
		fs.writeFileSync(p, '#!/bin/sh\necho "no daemon" >&2\nexit 1\n', {
			mode: 0o755,
		});
		return p;
	}
	const body =
		raw ??
		JSON.stringify(
			(ids ?? []).map((sessionId) => {
				const [id = sessionId, pid] = sessionId.split("@");
				const state = states[id] ? { state: states[id] } : {};
				return pid
					? { sessionId: id, pid: Number(pid), cwd, ...state }
					: { sessionId, cwd, ...state };
			}),
		);
	const out = path.join(dir, "agents.json");
	fs.writeFileSync(out, body);
	fs.writeFileSync(p, `#!/bin/sh\ncat ${shellQuote(out)}\n`, {
		mode: 0o755,
	});
	return p;
};

export interface Machine {
	mb?: number | null;
	sessions?: string[] | null;
	psLines?: string[];
	psFails?: boolean;
	self?: string;
	pss?: Record<string, number>;
	parents?: Record<string, string>;
	cwds?: Record<string, string>;
	environs?: Record<string, string[]>;
	reaped?: Array<{ pss: number | null }> | null;
	reapFails?: boolean;
	reapRaw?: string;
	args?: string[];
	json?: boolean;
	hostConfig?: Record<string, unknown>;
	agentsRaw?: string;
	load?: number | null;
	sessionCeiling?: string;
	landers?: Lander[];
	gates?: Gate[];
	heldRuns?: HeldRun[];
	typechecks?: Typecheck[];
	browserChecks?: ChargedMarker[];
	largeJobs?: ChargedMarker[];
	states?: Record<string, string>;
	windowsMb?: number;
	diskFreeGb?: number;
	diskFree?: string;
	queueUnreadable?: boolean;
	psPath?: string;
}

export const WHOLE_LANDER: Lander = { pid: process.pid, chargeMb: 1150 };

export const machineEnv = (m: Machine) => {
	const {
		mb = 4000,
		sessions = [SELF],
		psLines = ["claude /usr/bin/claude"],
		psFails = false,
		self = SELF,
		pss = {},
		parents = {},
		cwds = {},
		environs = {},
		reaped = [],
		reapFails = false,
		reapRaw,
		hostConfig = HOST_DRAW,
		agentsRaw,
		load = 0.5,
		sessionCeiling = "0",
		landers = [],
		gates = [],
		heldRuns = [],
		typechecks = [],
		browserChecks = [],
		largeJobs = [],
		states = {},
		windowsMb,
		psPath,
		diskFreeGb = 100,
		diskFree = `${diskFreeGb * 2 ** 30}/${200 * 2 ** 30}`,
	} = m;
	const host = writeHostRepo(dir, hostConfig);
	const minuteLog = path.join(dir, "memwatch-minute.jsonl");
	fs.rmSync(minuteLog, { force: true });
	if (windowsMb !== undefined)
		fs.writeFileSync(minuteLog, buildWindowsMinute(windowsMb));
	return {
		MEMWATCH_MINUTE_LOG: minuteLog,
		...buildIsolatedEnv(dir, {
			landers,
			gates,
			heldRuns,
			typechecks,
			browserChecks,
			largeJobs,
		}),
		WFC_MEMINFO: meminfo(mb),
		WFC_PS: psPath ?? ps(psLines, { fails: psFails }),
		WFC_CLAUDE_BIN: claude(sessions, { raw: agentsRaw, cwd: host, states }),
		WFC_PROC: writeProcRoot(dir, { pss, parents, cwds, environs }),
		WFC_REAP_SCRIPT: writeReapScript(dir, reaped, {
			fails: reapFails,
			raw: reapRaw,
		}),
		WFC_LOADAVG: writeLoadavg(dir, load),
		WFC_SESSION_CEILING: sessionCeiling,
		WFC_DISK_FREE: diskFree,
		CLAUDE_CODE_SESSION_ID: self,
		CLAUDE_PROJECT_DIR: host,
	};
};

export const run = (m: Machine) => {
	const { args = [], json = true, queueUnreadable = false } = m;
	const env = machineEnv(m);
	const queue = path.join(env.TMPDIR, "wfc-suite-queue");
	if (queueUnreadable) fs.chmodSync(queue, 0o000);
	let r: ReturnType<typeof runInProcess>;
	try {
		r = runInProcess(SCRIPT, [...(json ? ["--json"] : []), ...args], {
			env: { ...process.env, ...env },
		});
	} finally {
		if (queueUnreadable) fs.chmodSync(queue, 0o755);
	}
	return {
		status: r.status,
		stdout: r.stdout,
		stderr: r.stderr,
		json: r.stdout.trim().startsWith("{") ? JSON.parse(r.stdout) : null,
	};
};
