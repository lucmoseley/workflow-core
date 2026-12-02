import fs from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { buildKernelLine } from "./journalctl-fake.ts";
import { asObject, objectsIn } from "./json-shape.mts";
import { runInProcess } from "./run-in-process.js";
import { writeSchedClock } from "./sched-clock-fake.ts";

const KERNEL_STALL = path.join(__dirname, "..", "check-kernel-stall.js");

export const stallBootLines = (
	bootMs: number,
	stallMs: number,
	jiffies: number,
) => [
	buildKernelLine(bootMs, "Booting Linux on physical CPU 0x0"),
	buildKernelLine(stallMs, "rcu: INFO: rcu_preempt self-detected stall on CPU"),
	buildKernelLine(
		stallMs,
		`rcu: \t(t=${jiffies} jiffies g=29441 q=149 ncpus=8)`,
	),
];

export function writeKernelConfig(at: string, hz: number): string {
	fs.writeFileSync(at, gzipSync(`CONFIG_HZ_${hz}=y\nCONFIG_HZ=${hz}\n`));
	return at;
}

export function readStallNow(
	dir: string,
	env: Record<string, string>,
): { tS: number | null; windowsUptimeS: number | null } {
	const now = Date.now();
	const log = path.join(dir, "kernel.log");
	const lines = stallBootLines(now - 60_000, now, 9_435_698);
	fs.writeFileSync(log, `${lines.join("\n")}\n`);
	const r = runInProcess(KERNEL_STALL, ["--json"], {
		env: {
			...process.env,
			WFC_KERNEL_LOG: log,
			WFC_KERNEL_CONFIG: writeKernelConfig(path.join(dir, "config.gz"), 250),
			WFC_WEVTUTIL: path.join(dir, "no-wevtutil"),
			WFC_SCHED_CLOCK: writeSchedClock(path.join(dir, "clock"), {
				runtime: 2,
				busy: 2,
			}),
			...env,
		},
	});
	const out: unknown = JSON.parse(r.stdout);
	const figure = objectsIn(asObject(out)?.stallFigures)[0];
	const tS = figure?.tS;
	const windowsUptimeS = figure?.windowsUptimeS;
	return {
		tS: typeof tS === "number" ? tS : null,
		windowsUptimeS: typeof windowsUptimeS === "number" ? windowsUptimeS : null,
	};
}
