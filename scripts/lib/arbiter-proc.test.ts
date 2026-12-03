// @vitest-environment node

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import { describe, expect, it, vi } from "vitest";
import type { LockRecord } from "./arbiter-records.js";
import { proc } from "./arbiter-testkit.ts";
import { ignoreFailure } from "./caught.js";

describe("procStart — the kernel token that makes a recycled pid detectable", () => {
	it("returns null for a pid with no process", () => {
		expect(proc.readProcStartOf(4_194_303)).toBeNull();
	});

	it("reads field 22 for a live process, past a comm full of traps", () => {
		const comm = "/proc/self/comm";
		const saved = fs.readFileSync(comm, "utf8").trim();
		fs.writeFileSync(comm, "w) x (y");
		try {
			const stat = fs.readFileSync(`/proc/${process.pid}/stat`, "utf8");
			const known = `${process.pid} (w) x (y) `;
			expect(stat.startsWith(known)).toBe(true);
			expect(proc.readProcStartOf(process.pid)).toMatch(/^\d+$/);
			expect(proc.readProcStartOf(process.pid)).toBe(
				stat.slice(known.length).split(" ")[19],
			);
		} finally {
			fs.writeFileSync(comm, saved);
		}
	});
});

describe("what /proc calls alive", () => {
	const waitForStat = async (pid: number, ready: RegExp) => {
		let stat = "";
		// guess, #5529
		for (const deadline = Date.now() + 20_000; Date.now() < deadline; ) {
			stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
			if (ready.test(stat)) return;
			await new Promise((r) => setTimeout(r, 20));
		}
		throw new Error(`no ${ready} in /proc/${pid}/stat, last: ${stat}`);
	};

	it("counts a ZOMBIE as no process at all", async () => {
		const parent = spawn("sh", ["-c", "sleep 600 & echo $!; exec sleep 600"]);
		let zpid: number | undefined;
		try {
			zpid = await new Promise<number>((resolve) =>
				parent.stdout.once("data", (d) => resolve(Number(String(d).trim()))),
			);
			await waitForStat(parent.pid as number, /^\d+ \(sleep\) /);
			process.kill(zpid);
			await waitForStat(zpid, /^\d+ \(\w+\) Z /);
			expect(proc.readProcStartOf(zpid)).toBeNull();
		} finally {
			parent.kill();
			ignoreFailure(() => {
				if (zpid) process.kill(zpid);
			});
		}
	});
});

describe("liveness — the production path the proving harness cannot reach", () => {
	it("a lock whose pid and procStart still match is held", () => {
		expect(
			proc.holderAlive({
				pid: process.pid,
				procStart: proc.readProcStartOf(process.pid),
			}),
		).toBe(true);
	});

	it("a recycled pid does NOT read as the original holder", () => {
		expect(proc.holderAlive({ pid: process.pid, procStart: "999999999" })).toBe(
			false,
		);
	});

	it("a dead pid releases the lock", () => {
		expect(proc.holderAlive({ pid: 4_194_303, procStart: "12345" })).toBe(
			false,
		);
	});

	it("a lock with no pid at all is breakable, not permanent", () => {
		const ancient: Partial<LockRecord> = { sessionId: "ancient" };
		expect(proc.holderAlive(ancient)).toBe(false);
	});

	it("a vanished job directory does NOT release a holder whose process lives", () => {
		const orphaned = {
			pid: process.pid,
			procStart: proc.readProcStartOf(process.pid),
			stateFile: "/nonexistent/gone.json",
		};
		expect(proc.holderAlive(orphaned)).toBe(true);
	});
});

describe("a lock minted before a reboot", () => {
	const buildPair = () => ({
		pid: process.pid,
		procStart: proc.readProcStartOf(process.pid),
	});

	it("reads dead even when this boot has the same pair live", () => {
		expect(proc.holderAlive({ ...buildPair(), bootId: "another-boot" })).toBe(
			false,
		);
	});

	it("reads alive on its own boot, and on a lock minted with no boot id to read", () => {
		expect(
			proc.holderAlive({ ...buildPair(), bootId: proc.readCurrentBootId() }),
		).toBe(true);
		expect(proc.holderAlive(buildPair())).toBe(true);
	});
});

describe("this process's own identity record", () => {
	it("reads as a live holder on this boot", () => {
		const me = proc.readOwnIdentity();
		expect(me.pid).toBe(process.pid);
		expect(me.bootId).toBe(proc.readCurrentBootId());
		expect(proc.holderAlive(me)).toBe(true);
	});

	it("reads the root holderAlive reads, so a WFC_PROC fixture judges it as it wrote it", () => {
		const fake = fs.mkdtempSync(`${os.tmpdir()}/fake-proc-`);
		const real = fs.readFileSync(`/proc/${process.pid}/stat`, "utf8");
		const fields = real.slice(real.lastIndexOf(")") + 2).split(" ");
		fields[19] = "424242";
		fs.mkdirSync(`${fake}/${process.pid}`);
		fs.writeFileSync(
			`${fake}/${process.pid}/stat`,
			`${process.pid} (node) ${fields.join(" ")}`,
		);
		vi.stubEnv("WFC_PROC", fake);
		try {
			const me = proc.readOwnIdentity();
			expect(me.procStart).toBe("424242");
			expect(proc.holderAlive(me)).toBe(true);
			expect(proc.readOwnIdentity("/proc").procStart).not.toBe("424242");
		} finally {
			fs.rmSync(fake, { recursive: true, force: true });
		}
	});
});
