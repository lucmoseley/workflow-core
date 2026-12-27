import fs from "node:fs";
import os from "node:os";
import { caught } from "./caught.js";

// guess, workflow-core#7836
const HOLD_FREE_FRACTION = 0.1;
// guess, workflow-core#7836
const PRESSURE_FREE_FRACTION = 0.15;

export type DiskFree =
	| { ok: true; dir: string; freeBytes: number; sizeBytes: number }
	| { ok: false; dir: string; error: string };

const FAKED = /^(\d+)\/(\d+)$/;

function readFaked(dir: string, faked: string): DiskFree {
	const m = FAKED.exec(faked);
	if (!m)
		return {
			ok: false,
			dir,
			error: `WFC_DISK_FREE is ${faked}, not <free bytes>/<size bytes>`,
		};
	return { ok: true, dir, freeBytes: Number(m[1]), sizeBytes: Number(m[2]) };
}

function readDiskFree(dir: string = os.homedir()): DiskFree {
	const faked = process.env.WFC_DISK_FREE;
	if (faked) return readFaked(dir, faked);
	try {
		const s = fs.statfsSync(dir);
		return {
			ok: true,
			dir,
			freeBytes: s.bavail * s.bsize,
			sizeBytes: s.blocks * s.bsize,
		};
	} catch (err) {
		return { ok: false, dir, error: caught(err).message };
	}
}

const isBelow = (disk: DiskFree, fraction: number): boolean =>
	disk.ok && disk.freeBytes < disk.sizeBytes * fraction;

const formatGb = (bytes: number): string => (bytes / 2 ** 30).toFixed(1);

const describeBelow = (
	disk: Extract<DiskFree, { ok: true }>,
	fraction: number,
): string =>
	`${formatGb(disk.freeBytes)} GB free on ${disk.dir}'s filesystem, under its ${formatGb(disk.sizeBytes * fraction)} GB floor (${fraction * 100}% of ${formatGb(disk.sizeBytes)} GB)`;

export {
	describeBelow,
	HOLD_FREE_FRACTION,
	isBelow,
	PRESSURE_FREE_FRACTION,
	readDiskFree,
};
