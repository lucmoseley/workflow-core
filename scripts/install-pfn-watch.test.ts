// @vitest-environment node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeFakeBin } from "./lib/fake-bin.ts";
import { writePowershell } from "./lib/powershell-fake.ts";
import { systemctlCalls, writeSystemctl } from "./lib/systemctl-fake.ts";
import { writeWslpath } from "./lib/wslpath-fake.ts";

const INSTALL = path.resolve(__dirname, "install-pfn-watch.sh");
const REMOVE = path.resolve(__dirname, "remove-pfn-watch.sh");
const PS1 = path.resolve(__dirname, "win-interop-watchdog/live-dump.ps1");

let dir: string;
const at = (...p: string[]) => path.join(dir, ...p);
const unit = (name: string) => at("config/systemd/user", name);

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "install-pfn-watch-"));
	for (const d of ["bin", "diag", "repo/scripts/win-interop-watchdog"])
		fs.mkdirSync(at(d), { recursive: true });
	fs.copyFileSync(INSTALL, at("repo/scripts/install-pfn-watch.sh"));
	fs.copyFileSync(PS1, at("repo/scripts/win-interop-watchdog/live-dump.ps1"));
	fs.writeFileSync(at("repo/scripts/pfn-watch.mts"), "");
	spawnSync("git", ["init", "-q", at("repo")]);
	writeFakeBin(at("bin"), "gh", "exit 0");
	writeFakeBin(at("bin"), "curl", "exit 0");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const run = (script: string, unset: string[] = [], extra = {}) => {
	const env: NodeJS.ProcessEnv = {
		PATH: `${at("bin")}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
		HOME: dir,
		XDG_CONFIG_HOME: at("config"),
		WFC_SYSTEMCTL: writeSystemctl(at("systemctl")),
		WFC_POWERSHELL: writePowershell(at("bin")).bin,
		WFC_WSLPATH: writeWslpath(at("bin")),
		WFC_DIAG_DIR: at("diag"),
		...extra,
	};
	for (const name of unset) delete env[name];
	const r = spawnSync("bash", [script], { encoding: "utf8", env });
	return { ...r, systemctl: systemctlCalls(at("systemctl")) };
};

describe("install-pfn-watch", () => {
	it("copies the dump script, writes a 2-hourly timer running pfn-watch.mts, and enables it", () => {
		const r = run(at("repo/scripts/install-pfn-watch.sh"));
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(fs.existsSync(at("diag/live-dump.ps1"))).toBe(true);
		expect(fs.readFileSync(at("bin/powershell-calls"), "utf8")).toBe(
			`-NoProfile -ExecutionPolicy Bypass -File ${at("diag")}\\live-dump.ps1 -Check\n`,
		);
		expect(fs.readFileSync(unit("pfn-watch.timer"), "utf8")).toContain(
			"OnCalendar=*-*-* 00/2:00:00\nPersistent=true\n",
		);
		expect(fs.readFileSync(unit("pfn-watch.service"), "utf8")).toContain(
			`ExecStart=${process.execPath} ${fs.realpathSync(at("repo"))}/scripts/pfn-watch.mts\n`,
		);
		expect(r.systemctl.join("\n")).toContain(
			"--user enable --now pfn-watch.timer",
		);
	});

	it("refuses with neither XDG_CONFIG_HOME nor HOME, naming HOME, before touching Windows", () => {
		const r = run(at("repo/scripts/install-pfn-watch.sh"), [
			"HOME",
			"XDG_CONFIG_HOME",
		]);
		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain("HOME: is not set");
		expect(fs.existsSync(at("diag/live-dump.ps1"))).toBe(false);
		expect(r.systemctl).toEqual([]);
	});
});

describe("remove-pfn-watch", () => {
	const writeSchtasks = () =>
		writeFakeBin(
			at("bin"),
			"schtasks.exe",
			`echo "$*" >> ${at("schtasks-calls")}
case "$1" in /Query) [ -f ${at("deleted")} ] && exit 1; exit 0;; /Delete) touch ${at("deleted")};; esac`,
		);

	it("removes the timer, deletes the task and every watch dump, its scan and evidence, and leaves other dumps", () => {
		for (const f of [
			"dumps/watch-261211-120000.dmp",
			"dumps/watch-261211-120000.dmp.pfnscan.json",
			"dumps/watch-261211-100000.dmp.pfnscan.failed",
			"dumps/watch-261211-120000.dmp.evidence/etw/WdDiag.etl.002",
			"dumps/live-261204-070010.dmp.pfnscan.json",
			"live-dump.ps1",
			"pfn-watch.log",
			"register.log",
			"dumps.log",
		]) {
			fs.mkdirSync(path.dirname(at("diag", f)), { recursive: true });
			fs.writeFileSync(at("diag", f), "");
		}
		fs.mkdirSync(at("config/systemd/user"), { recursive: true });
		fs.writeFileSync(unit("pfn-watch.timer"), "");
		fs.writeFileSync(unit("pfn-watch.service"), "");
		const r = run(REMOVE, [], { WFC_SCHTASKS: writeSchtasks() });
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(r.systemctl.join("\n")).toContain(
			"--user disable --now pfn-watch.timer",
		);
		expect(fs.existsSync(unit("pfn-watch.timer"))).toBe(false);
		expect(fs.readFileSync(at("schtasks-calls"), "utf8")).toContain(
			"/Delete /TN PFN watch live dump /F",
		);
		expect(fs.readdirSync(at("diag")).sort()).toEqual(["dumps", "dumps.log"]);
		expect(fs.readdirSync(at("diag/dumps"))).toEqual([
			"live-261204-070010.dmp.pfnscan.json",
		]);
	});

	it("refuses where the task outlives its deletion", () => {
		const bin = writeFakeBin(
			at("bin"),
			"schtasks.exe",
			`case "$1" in /Query) exit 0;; *) exit 1;; esac`,
		);
		const r = run(REMOVE, [], { WFC_SCHTASKS: bin });
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("is still registered");
	});
});
