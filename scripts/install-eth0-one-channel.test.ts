// @vitest-environment node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeFakeBin } from "./lib/fake-bin.ts";
import { systemctlCalls, writeSystemctl } from "./lib/systemctl-fake.ts";

const INSTALL = path.resolve(__dirname, "install-eth0-one-channel.sh");

let dir: string;
const at = (...p: string[]) => path.join(dir, ...p);

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "install-eth0-one-channel-"));
	fs.mkdirSync(at("bin"));
	fs.mkdirSync(at("units"));
	writeFakeBin(at("bin"), "ethtool", `echo "$*" >> ${at("ethtool-calls")}`);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const run = (unitDir: string, searchPath = `${at("bin")}:/usr/bin:/bin`) => {
	const r = spawnSync("/bin/bash", [INSTALL], {
		encoding: "utf8",
		env: {
			PATH: searchPath,
			WFC_SYSTEM_UNIT_DIR: unitDir,
			WFC_SYSTEMCTL: writeSystemctl(at("systemctl")),
		},
	});
	return { ...r, systemctl: systemctlCalls(at("systemctl")) };
};

describe("install-eth0-one-channel", () => {
	it("enables a boot unit that cannot be started by hand, and leaves the running eth0 alone", () => {
		const r = run(at("units"));
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		const unit = fs.readFileSync(at("units/eth0-one-channel.service"), "utf8");
		expect(unit).toContain("\nExecStart=ethtool -L eth0 combined 1\n");
		expect(unit).toContain("\nRefuseManualStart=yes\n");
		expect(r.systemctl).toEqual([
			"systemctl daemon-reload",
			"systemctl enable eth0-one-channel.service",
		]);
		expect(fs.existsSync(at("ethtool-calls"))).toBe(false);
	});

	it("refuses without write access to the unit directory, naming sudo", () => {
		const r = run(at("absent"));
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			`cannot write ${at("absent")} - run as root: sudo bash`,
		);
		expect(r.systemctl).toEqual([]);
	});

	it("refuses where ethtool is absent, naming its package, and writes no unit", () => {
		const r = run(at("units"), at("units"));
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			"ethtool is not on PATH; the unit needs it: sudo apt install ethtool",
		);
		expect(fs.readdirSync(at("units"))).toEqual([]);
		expect(r.systemctl).toEqual([]);
	});
});
