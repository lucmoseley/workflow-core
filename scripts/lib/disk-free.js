const fs = require("node:fs");
const os = require("node:os");
const { caught } = require("./caught.js");

// kubelet's default hard eviction threshold, nodefs.available<10%: https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/
const HOLD_FREE_FRACTION = 0.1;
// kubelet's default imageGCHighThresholdPercent, 85: https://kubernetes.io/docs/reference/config-api/kubelet-config.v1beta1/
const PRESSURE_FREE_FRACTION = 0.15;

/**
 * @typedef {{ ok: true, dir: string, freeBytes: number, sizeBytes: number }
 *   | { ok: false, dir: string, error: string }} DiskFree
 */

/**
 * @param {string} [dir]
 * @returns {DiskFree}
 */
function readDiskFree(dir = os.homedir()) {
	const faked = process.env.WFC_DISK_FREE;
	if (faked) {
		const [freeBytes = 0, sizeBytes = 0] = faked.split("/").map(Number);
		return { ok: true, dir, freeBytes, sizeBytes };
	}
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

/** @param {DiskFree} disk @param {number} fraction */
const isBelow = (disk, fraction) =>
	disk.ok && disk.freeBytes < disk.sizeBytes * fraction;

/** @param {number} bytes */
const gb = (bytes) => (bytes / 2 ** 30).toFixed(1);

/** @param {Extract<DiskFree, {ok: true}>} disk @param {number} fraction */
const describeBelow = (disk, fraction) =>
	`${gb(disk.freeBytes)} GB free on ${disk.dir}'s filesystem, under its ${gb(disk.sizeBytes * fraction)} GB floor (${fraction * 100}% of ${gb(disk.sizeBytes)} GB)`;

module.exports = {
	describeBelow,
	HOLD_FREE_FRACTION,
	isBelow,
	PRESSURE_FREE_FRACTION,
	readDiskFree,
};
