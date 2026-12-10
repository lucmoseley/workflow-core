// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openBitmapDump } from "./kernel-dump.mts";

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "kernel-dump-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const FIRST_PAGE = 0x30_00;

function writeDump(
	held: number[],
	{ sig = "SDMPDUMP", pages = held.length } = {},
) {
	const head = Buffer.alloc(FIRST_PAGE);
	head.write("PAGEDU64", 0, "latin1");
	head.write(sig, 0x20_00, "latin1");
	head.writeBigUInt64LE(BigInt(FIRST_PAGE), 0x20_20);
	head.writeBigUInt64LE(BigInt(pages), 0x20_28);
	head.writeBigUInt64LE(BigInt(64), 0x20_30);
	for (const pfn of held) head[0x20_38 + (pfn >> 3)] |= 1 << (pfn & 7);
	const file = path.join(dir, "MEMORY.DMP");
	fs.writeFileSync(
		file,
		Buffer.concat([head, ...held.map((pfn) => Buffer.alloc(4096, pfn))]),
	);
	return file;
}

describe("openBitmapDump", () => {
	it("reads each held page from its place after the bitmap", () => {
		const dump = openBitmapDump(writeDump([3, 40]));
		if ("why" in dump) throw new Error(dump.why);
		expect([3, 4, 40, 64].map(dump.present)).toEqual([
			true,
			false,
			true,
			false,
		]);
		expect(dump.readPage(40)?.[0]).toBe(40);
		expect(dump.readPage(3)?.[4095]).toBe(3);
		expect(dump.readPage(4)).toBeNull();
		dump.close();
	});

	it("says why for a dump that is not a bitmap dump", () => {
		expect(openBitmapDump(writeDump([3], { sig: "PAGEDUMP" }))).toEqual({
			why: "the dump is not a bitmap dump",
		});
	});

	it("says why where the bitmap and the header disagree on the page count", () => {
		expect(openBitmapDump(writeDump([3, 40], { pages: 3 }))).toEqual({
			why: "the dump's bitmap holds 2 pages, its header 3",
		});
	});
});
