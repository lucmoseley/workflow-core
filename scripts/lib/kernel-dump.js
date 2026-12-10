// #7599
const fs = require("node:fs");

// _SUMMARY_DUMP offsets, as volatility3's crash layer reads them:
// https://github.com/volatilityfoundation/volatility3/blob/develop/volatility3/framework/layers/crash.py
const SUMMARY_AT = 0x20_00;
const SUMMARY_BYTES = 0x38;
const PAGE_BYTES = 4096;

/** @param {number} x */
function popcount32(x) {
	let v = x - ((x >>> 1) & 0x55_55_55_55);
	v = (v & 0x33_33_33_33) + ((v >>> 2) & 0x33_33_33_33);
	return (((v + (v >>> 4)) & 0x0f_0f_0f_0f) * 0x01_01_01_01) >>> 24;
}

/**
 * @param {string} file
 * @returns {{present: (pfn: number) => boolean,
 *   readPage: (pfn: number) => Buffer | null, close: () => void}
 *   | {why: string}}
 */
function openBitmapDump(file) {
	const fd = fs.openSync(file, "r");
	const head = Buffer.alloc(SUMMARY_BYTES);
	fs.readSync(fd, head, 0, SUMMARY_BYTES, SUMMARY_AT);
	const sig = head.toString("latin1", 0, 8);
	if (sig !== "SDMPDUMP" && sig !== "FDMPDUMP") {
		fs.closeSync(fd);
		return { why: "the dump is not a bitmap dump" };
	}
	const firstPage = Number(head.readBigUInt64LE(0x20));
	const pages = Number(head.readBigUInt64LE(0x28));
	const bits = Number(head.readBigUInt64LE(0x30));
	const words = Math.ceil(bits / 32);
	const bitmap = Buffer.alloc(words * 4);
	fs.readSync(fd, bitmap, 0, Math.ceil(bits / 8), SUMMARY_AT + SUMMARY_BYTES);
	const before = new Uint32Array(words + 1);
	for (let w = 0; w < words; w++)
		before[w + 1] = (before[w] ?? 0) + popcount32(bitmap.readUInt32LE(w * 4));
	// measured, #7599: the header's page count equals the bitmap's set bits
	if (before[words] !== pages) {
		fs.closeSync(fd);
		return {
			why: `the dump's bitmap holds ${before[words]} pages, its header ${pages}`,
		};
	}
	/** @param {number} pfn */
	const present = (pfn) =>
		pfn >= 0 && pfn < bits && ((bitmap[pfn >>> 3] ?? 0) >> (pfn & 7)) & 1;
	return {
		present: (pfn) => present(pfn) === 1,
		readPage(pfn) {
			if (present(pfn) !== 1) return null;
			const w = pfn >>> 5;
			const below = bitmap.readUInt32LE(w * 4) & ((1 << (pfn & 31)) - 1);
			const page = Buffer.alloc(PAGE_BYTES);
			const at =
				firstPage + ((before[w] ?? 0) + popcount32(below)) * PAGE_BYTES;
			return fs.readSync(fd, page, 0, PAGE_BYTES, at) === PAGE_BYTES
				? page
				: null;
		},
		close: () => fs.closeSync(fd),
	};
}

module.exports = { openBitmapDump };
