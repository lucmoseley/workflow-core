// @vitest-environment node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeFakeBin } from "./lib/fake-bin.ts";
import { buildPrintedAnswer, stubGhRoutes } from "./lib/gh-stub.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { systemctlCalls, writeSystemctl } from "./lib/systemctl-fake.ts";

const WATCH = path.join(__dirname, "trial-watch.mts");
const INSTALL = path.resolve(__dirname, "install-trial-watch.sh");
const REMOVE = path.resolve(__dirname, "remove-trial-watch.sh");
const TRACKER = "o/tracker";
const VIEW = `issue view 7840 --repo ${TRACKER} --json state`;
const COMMENT = `issue comment 7840 --repo ${TRACKER} --body-file -`;
const START = "2026-12-12T10:54:31+08:00";
const START_MS = Date.parse(START);
const DAY = 86_400_000;

let dir: string;
const at = (...p: string[]) => path.join(dir, ...p);
const write = (file: string, body = "", mtime?: number) => {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, body);
	if (mtime !== undefined) fs.utimesSync(file, mtime / 1000, mtime / 1000);
};
const read = (f: string) =>
	fs.existsSync(at(f)) ? fs.readFileSync(at(f), "utf8") : "";
const unit = (name: string) => at("config/systemd/user", name);
const minute = (ms: number, mb: number) =>
	JSON.stringify({
		ts: new Date(ms).toISOString(),
		win_avail_mb: mb,
		win_age_s: 60,
	});

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "trial-watch-"));
	write(at("trial", "trial-start.txt"), `${START}\r\n`);
	write(
		at(".claude", "workflow-core.json"),
		JSON.stringify({ tracker: TRACKER }),
	);
	fs.mkdirSync(at("win", "Windows", "Minidump"), { recursive: true });
	fs.mkdirSync(at("diag", "dumps"), { recursive: true });
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const powerXml = (id: number, ms: number, field: string) =>
	`<Event><System><Provider Name='Microsoft-Windows-Kernel-Power'/><EventID>${id}</EventID><TimeCreated SystemTime='${new Date(ms).toISOString()}'/></System><EventData><Data Name='${field}'>0</Data></EventData></Event>`;

const watch = ({
	state = "OPEN",
	events = "",
	nowMs = START_MS + 8 * DAY,
	args = [] as string[],
} = {}) => {
	const bin = at("bin");
	const wevtutil = writeFakeBin(
		bin,
		"wevtutil.exe",
		`printf '%s\\n' "$*" >> ${at("wevtutil-calls")}
printf '%s' ${JSON.stringify(events)}`,
	);
	const r = keptSpawn("boundary").spawnSync(
		process.execPath,
		[WATCH, ...args],
		{
			encoding: "utf8",
			env: {
				...process.env,
				TZ: "Etc/GMT-8",
				CLAUDE_PROJECT_DIR: dir,
				WFC_NOW: new Date(nowMs).toISOString(),
				WFC_TRIAL_DIR: at("trial"),
				WFC_WINDOWS_ROOT: at("win"),
				WFC_DIAG_DIR: at("diag"),
				WFC_WEVTUTIL: wevtutil,
				MEMWATCH_MINUTE_LOG: at("memwatch-minute.jsonl"),
				XDG_CONFIG_HOME: at("config"),
				WFC_SYSTEMCTL: writeSystemctl(at("systemctl")),
				WFC_GH: stubGhRoutes(
					dir,
					{
						[VIEW]: buildPrintedAnswer(`{"state":"${state}"}\n`),
						[COMMENT]: buildPrintedAnswer("https://x/1#issuecomment-1\n"),
					},
					{ log: at("gh.log"), bodies: at("gh.bodies") },
				).gh,
			},
		},
	);
	return { ...r, gh: read("gh.log"), bodies: read("gh.bodies") };
};

describe("trial-watch", () => {
	it("reads the real sources and posts a fail naming each kind of evidence on #7840", () => {
		const now = START_MS + 8 * DAY;
		write(
			at("memwatch-minute.jsonl"),
			`${[minute(now - 8 * DAY, 100), minute(now - DAY, 1200), minute(now - 60_000, 1300)].join("\n")}\n`,
		);
		const crashDir = at("win", "Users", os.userInfo().username, "crashdumps");
		write(path.join(crashDir, "MEMORY-112426.DMP"), "", START_MS - DAY);
		write(path.join(crashDir, "notes.txt"), "", START_MS + DAY);
		write(at("win", "Windows", "MEMORY.DMP"), "", START_MS + 2 * DAY);
		const flagged = JSON.stringify({ flagged: [{ pfn: "0xbbf4b0" }] });
		write(at("diag", "dumps", "watch-261213-100000.dmp.pfnscan.json"), flagged);
		write(at("diag", "dumps", "watch-261213-120000.dmp.pfnscan.json"), flagged);
		const reset = START_MS + 3 * DAY;
		const r = watch({
			events:
				powerXml(41, reset, "BugcheckCode") +
				powerXml(142, reset, "ResetReasonMask"),
		});
		expect(r.stderr).toContain(" fail ");
		expect(r.status).toBe(0);
		expect(read("wevtutil-calls")).toContain(
			"TimeCreated[@SystemTime>='2026-12-12T02:54:31.000Z']",
		);
		expect(r.gh).toBe(`${VIEW}\n${COMMENT}\n`);
		expect(r.bodies).toContain("**Trial watch: fail** (#7839)");
		expect(r.bodies).toContain(`${at("win", "Windows", "MEMORY.DMP")}\``);
		expect(r.bodies).not.toContain("MEMORY-112426");
		expect(r.bodies).not.toContain("notes.txt");
		expect(r.bodies).toContain(
			"(BugcheckCode 0) with 142 at 2026-12-15T02:54:31.000Z (ResetReasonMask 0)",
		);
		expect(r.bodies).toContain(
			"PFN 0xbbf4b0 in two consecutive live dumps, watch-261213-100000.dmp and watch-261213-120000.dmp",
		);
		expect(read("trial/trial-watch.log")).toContain(" fail bugcheck dump ");
		expect(read("trial/trial-watch.log")).not.toContain("p10 100 MB");
	});

	it("logs a clean day with the 7-day memory figures and posts nothing", () => {
		const now = START_MS + 8 * DAY;
		write(
			at("memwatch-minute.jsonl"),
			`${[
				minute(now - 2 * DAY, 900),
				minute(now - DAY, 1200),
				minute(now - 60_000, 1300),
			].join("\n")}\n`,
		);
		const r = watch();
		expect(r.status).toBe(0);
		expect(r.gh).toBe(`${VIEW}\n`);
		expect(read("trial/trial-watch.log")).toMatch(
			/^\S+ clean win_avail_mb over 7 days: p10 900 MB, median 1200 MB \(3 minutes\)\n$/,
		);
	});
	it("exits 2 on an argument, printing the usage", () => {
		const r = watch({ args: ["extra"] });
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("usage: node scripts/trial-watch.mts");
	});

	it("once #7840 is closed, removes its own timer, units and log through remove-trial-watch.sh", () => {
		write(unit("trial-watch.timer"));
		write(unit("trial-watch.service"));
		write(at("trial", "trial-watch.log"), "x clean\n");
		const r = watch({ state: "CLOSED" });
		expect(r.status).toBe(0);
		expect(r.gh).toBe(`${VIEW}\n`);
		expect(systemctlCalls(at("systemctl")).join("\n")).toContain(
			"--user disable --now trial-watch.timer",
		);
		expect(fs.existsSync(unit("trial-watch.timer"))).toBe(false);
		expect(fs.readdirSync(at("trial"))).toEqual(["trial-start.txt"]);
	});

	it("with no memwatch log exits 1 and posts the failure on #7840", () => {
		const r = watch();
		expect(r.status).toBe(1);
		expect(r.gh).toBe(`${VIEW}\n${COMMENT}\n`);
		expect(r.bodies).toContain(
			"**The trial watch run failed** (#7839): " +
				at("memwatch-minute.jsonl") +
				" is absent",
		);
	});
});

describe("install-trial-watch", () => {
	const run = (script: string, extra: NodeJS.ProcessEnv = {}) => {
		const env: NodeJS.ProcessEnv = {
			PATH: `${at("bin")}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
			HOME: dir,
			XDG_CONFIG_HOME: at("config"),
			WFC_SYSTEMCTL: writeSystemctl(at("systemctl")),
			WFC_TRIAL_DIR: at("trial"),
			...extra,
		};
		const r = spawnSync("bash", [script], { encoding: "utf8", env });
		return { ...r, systemctl: systemctlCalls(at("systemctl")) };
	};
	beforeEach(() => {
		fs.mkdirSync(at("repo/scripts"), { recursive: true });
		fs.copyFileSync(INSTALL, at("repo/scripts/install-trial-watch.sh"));
		fs.writeFileSync(at("repo/scripts/trial-watch.mts"), "");
		spawnSync("git", ["init", "-q", at("repo")]);
		writeFakeBin(at("bin"), "gh", "exit 0");
	});

	it("writes a daily timer running trial-watch.mts and enables it", () => {
		const r = run(at("repo/scripts/install-trial-watch.sh"));
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(fs.readFileSync(unit("trial-watch.timer"), "utf8")).toContain(
			"OnCalendar=*-*-* 12:00:00\nPersistent=true\n",
		);
		expect(fs.readFileSync(unit("trial-watch.service"), "utf8")).toContain(
			`ExecStart=${process.execPath} ${fs.realpathSync(at("repo"))}/scripts/trial-watch.mts\n`,
		);
		expect(r.systemctl.join("\n")).toContain(
			"--user enable --now trial-watch.timer",
		);
	});

	it("refuses before the trial has started, writing no unit", () => {
		fs.rmSync(at("trial", "trial-start.txt"));
		const r = run(at("repo/scripts/install-trial-watch.sh"));
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("the trial has not started");
		expect(fs.existsSync(unit("trial-watch.timer"))).toBe(false);
	});

	it("is undone by remove-trial-watch.sh: timer, units and log go, the trial start stays", () => {
		run(at("repo/scripts/install-trial-watch.sh"));
		write(at("trial", "trial-watch.log"), "x clean\n");
		const r = run(REMOVE);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(r.systemctl.join("\n")).toContain(
			"--user disable --now trial-watch.timer",
		);
		expect(fs.existsSync(unit("trial-watch.timer"))).toBe(false);
		expect(fs.existsSync(unit("trial-watch.service"))).toBe(false);
		expect(fs.readdirSync(at("trial"))).toEqual(["trial-start.txt"]);
	});
});
