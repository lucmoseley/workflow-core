// @vitest-environment node
import { describe, expect, it } from "vitest";
import { layoutOutput } from "./cdb-fake.ts";
import {
	checkPtes,
	chunks,
	emptyScan,
	formatReport,
	parseIdentity,
	parseLayout,
	revisitInto,
	scanInto,
} from "./pfn-scan.js";

// #5735
const IDENTITY = `1: kd> .echo @@lmi
@@lmi
1: kd> !lmi nt
Debug Data Dirs: Type  Size     VA  Pointer
             CODEVIEW    25, 4ff7c,   4f77c RSDS - GUID: {C88DB430-8AC3-0EFB-3914-4EB14B6C6330}
               Age: 1, Pdb: ntkrnlmp.pdb
1: kd> .echo @@end
@@end
`;

const FIRST = 0x8_00_00;
const RAM = 0x88_00_00;
const layoutOf = () => {
	const l = parseLayout(
		layoutOutput([
			[0x1_00, 0x10],
			[FIRST, 0xb8_00_00],
		]),
	);
	if ("why" in l) throw new Error(l.why);
	return l;
};

const q = (s: string) => BigInt(`0x${s.replace(/'/g, "")}`);
type Entry = [bigint, bigint, bigint, bigint, bigint, bigint];
const entries = (list: Entry[]) => {
	const b = Buffer.alloc(list.length * 0x30);
	list.forEach((e, i) => {
		e.forEach((v, j) => {
			b.writeBigUInt64LE(v, i * 0x30 + j * 8);
		});
	});
	return b;
};

// #7486, #5735
const DEC_8: Entry = [
	q("00000000'00000001"),
	q("6f3fe8e2'82a6c5e7"),
	q("00000003'00000088"),
	q("00000000'00000001"),
	q("00000000'05560001"),
	q("00040000'000cc305"),
];
const NOV_24: Entry = [
	q("00000000'00000001"),
	q("ffffd888'7f3fab68"),
	q("00000000'00000008"),
	q("80000000'00000001"),
	q("00000000'05560001"),
	q("71b53de1'c168c949"),
];
const ACTIVE: Entry = [
	q("00000000'00000001"),
	q("fffffe81'07ab2570"),
	q("00000000'00000008"),
	q("00000000'00000001"),
	q("00000000'05560001"),
	q("00040000'0098ccd8"),
];
const STANDBY_HEAD: Entry = [
	q("0a7ad91f'fffff80d"),
	q("ffff940f'fb2fbf98"),
	q("80810000'00000000"),
	q("309c122f'ffffff4d"),
	q("00000000'00520000"),
	q("00440000'0098ccd8"),
];
const ZEROED_END: Entry = [
	q("0000000f'ffffffff"),
	q("80000000'00000000"),
	BigInt(0),
	q("3000000f'ffffffff"),
	q("00000000'00800000"),
	q("00040000'00000000"),
];

const ends = Array.from({ length: 8 }, () => ZEROED_END);

const scanOf = (
	list: Entry[],
	first = RAM,
	present?: (pfn: number) => boolean,
) => {
	const l = layoutOf();
	const scan = emptyScan(l, present ? { present } : undefined);
	const bytes = entries(list);
	scanInto(scan, l, BigInt(first), bytes);
	revisitInto(scan, l, BigInt(first), bytes);
	return { l, scan };
};

describe("parseIdentity", () => {
	it("reads the PDB name and its symbol-store key", () => {
		expect(parseIdentity(IDENTITY)).toEqual({
			pdb: "ntkrnlmp.pdb",
			key: `${"C88DB430-8AC3-0EFB-3914-4EB14B6C6330".replace(/-/g, "")}1`,
		});
	});

	it("says why where no GUID is printed", () => {
		expect(parseIdentity("@@lmi\nnothing\n@@end\n")).toHaveProperty("why");
	});
});

describe("parseLayout", () => {
	it("reads the database, each field the scan checks, the PTE layout and RAM runs", () => {
		const l = layoutOf();
		expect(l.database).toBe(q("ffffe980'00000000"));
		expect(l.pteBase).toBe(q("fffffe80'00000000"));
		expect(l.entrySize).toBe(0x30);
		expect(l.offsets).toEqual({ u1: 0, pteAddress: 8, u2: 0x18, u4: 0x28 });
		expect(l.location).toEqual({ byte: 0x22, pos: 0, bits: 3 });
		expect(l.reading).toEqual({ byte: 0x22, pos: 5, bits: 1 });
		expect(l.flink).toEqual({ pos: 0, bits: 36 });
		expect(l.blink).toEqual({ pos: 0, bits: 36 });
		expect(l.pteFrame).toEqual({ pos: 12, bits: 36 });
		expect(l.fields.Partition).toEqual({ pos: 39, bits: 10 });
		expect(l.runs).toEqual([
			{ base: BigInt(0x1_00), count: BigInt(0x10) },
			{ base: BigInt(FIRST), count: BigInt(0xb8_00_00) },
		]);
	});

	it("says why where the symbols gave no layout", () => {
		expect(parseLayout("@@db\nCouldn't resolve\n@@end\n")).toHaveProperty(
			"why",
		);
	});

	it("says why where a field the scan reads is missing", () => {
		const text = layoutOutput([[0x1_00, 0x10]]).replace(
			/^.*Flink : Pos.*$/m,
			"",
		);
		expect(parseLayout(text)).toEqual({
			why: "_MMPFN or _MMPTE_HARDWARE lacks a field the scan reads",
		});
	});
});

describe("scanInto and revisitInto", () => {
	const intact = [
		...Array.from({ length: 8 }, () => ACTIVE),
		...Array.from({ length: 8 }, () => STANDBY_HEAD),
		...Array.from({ length: 8 }, () => ZEROED_END),
	];

	it("flags nothing in intact entries, list-head links and list ends included", () => {
		const { scan } = scanOf(intact);
		expect(scan.read).toBe(BigInt(24));
		expect(scan.flagged).toEqual([]);
	});

	it("flags the 8 Dec entry's PteAddress", () => {
		const { scan } = scanOf([...intact, DEC_8]);
		expect(scan.flagged).toHaveLength(1);
		expect(scan.flagged[0]).toMatchObject({
			pfn: BigInt(RAM + 24),
			address: q("ffffe980'00000000") + BigInt((RAM + 24) * 0x30),
			offset: 8,
			qword: q("6f3fe8e2'82a6c5e7"),
			reasons: ["PteAddress is not a kernel address"],
		});
	});

	it("flags the 24 Nov entry's u4", () => {
		const { scan } = scanOf([...intact, NOV_24]);
		expect(scan.flagged).toHaveLength(1);
		expect(scan.flagged[0]).toMatchObject({ offset: 0x28 });
		expect(scan.flagged[0]?.reasons).toEqual([
			"PteFrame 0x1c168c949 is not RAM",
			"Partition 0x27b",
			"Unused1 set",
			"bits 55–63 set, which no field names",
			"rare high bits 0x71b53de",
		]);
	});

	it("flags a misaligned PteAddress and a list link that is neither RAM nor a list head", () => {
		const misaligned: Entry = [...ACTIVE];
		misaligned[1] = q("fffffe81'07ab2574");
		const badLink: Entry = [...STANDBY_HEAD];
		badLink[3] = q("00000000'12345678");
		const { scan } = scanOf([...intact, misaligned, badLink]);
		expect(scan.flagged.map((f) => [f.offset, f.reasons])).toEqual([
			[8, ["PteAddress is not 8-byte aligned"]],
			[0x18, ["Blink 0x12345678 is not RAM or a list head"]],
		]);
	});

	it("reads no Flink on a page being read in, whose u1 holds the read's event, as on PFN 0x9496cc in #7712's watch-261211-122551.dmp", () => {
		const event = q("ffffc80d'0e0a57f0");
		const reading: Entry = [...STANDBY_HEAD];
		reading[0] = event;
		reading[4] = q("00000000'00620000");
		const listed: Entry = [...STANDBY_HEAD];
		listed[0] = event;
		const { scan } = scanOf([...intact, reading, listed]);
		expect(scan.flagged.map((f) => [f.offset, f.reasons])).toEqual([
			[0, ["Flink 0xd0e0a57f0 is not RAM or a list head"]],
		]);
	});

	it("checks no PteAddress or link on a bad page", () => {
		const bad: Entry = [...DEC_8];
		bad[4] = q("00000000'00050000");
		bad[0] = q("00000000'12345678");
		expect(scanOf([...intact, bad]).scan.flagged).toEqual([]);
	});
});

const PTE_BASE = q("fffffe80'00000000");
const ownerOf = (a: bigint) =>
	PTE_BASE + ((a >> BigInt(12)) & q("f'ffffffff")) * BigInt(8);
const buildSource = (readPage: (pfn: number) => Buffer | null, root = 0) => ({
	readPage,
	directoryTableBase: BigInt(root) << BigInt(12),
});

describe("checkPtes", () => {
	const pte = q("fffffe81'07ab2570");
	const page = (descriptor: bigint) => {
		const b = Buffer.alloc(0x10_00);
		b.writeBigUInt64LE(descriptor, 0x5_70);
		return b;
	};
	const run = (owner: bigint, descriptor: bigint) => {
		const active: Entry = [...ACTIVE];
		active[5] = BigInt(0x4_00_00_00_00_00_00) | BigInt(RAM + 1);
		const table: Entry = [...ACTIVE];
		table[1] = owner;
		table[5] = q("00040000'00000000");
		const { l, scan } = scanOf([active, table, ...ends], RAM, () => true);
		checkPtes(
			scan,
			l,
			buildSource(() => page(descriptor)),
		);
		return scan;
	};

	it("counts a PTE that maps its entry back", () => {
		const scan = run(ownerOf(pte), q("10e00008'80000f43"));
		expect(scan.ptes).toMatchObject({ mapped: 1, large: 0 });
		expect(scan.flagged).toEqual([]);
	});

	it("flags a PTE that maps another page", () => {
		const scan = run(ownerOf(pte), q("10e00008'81000f43"));
		expect(scan.flagged.map((f) => [f.offset, f.reasons])).toEqual([
			[8, ["its PTE maps 0x881000"]],
		]);
	});

	it("flags a PTE that is not valid", () => {
		const scan = run(ownerOf(pte), BigInt(0));
		expect(scan.flagged[0]?.reasons).toEqual([
			"its PTE 00000000'00000000 is not valid",
		]);
	});

	it("counts an entry whose page table the dump lacks", () => {
		const { l, scan } = scanOf([ACTIVE, ...ends], RAM, () => false);
		checkPtes(
			scan,
			l,
			buildSource(() => null),
		);
		expect(scan.ptes).toMatchObject({ mapped: 0, absent: 1, noPte: 0 });
		expect(scan.flagged).toEqual([]);
	});

	it("counts an active entry whose PteAddress names no PTE", () => {
		const unmapped: Entry = [...ACTIVE];
		unmapped[1] = BigInt(0);
		const { l, scan } = scanOf([unmapped, ...ends], RAM, () => true);
		checkPtes(
			scan,
			l,
			buildSource(() => null),
		);
		expect(scan.ptes).toMatchObject({ mapped: 0, absent: 0, noPte: 1 });
	});
});

describe("checkPtes where PteFrame is not the PTE's page", () => {
	const Root = RAM + 0x10;
	const pteTo = (frame: number, table: boolean) =>
		(BigInt(frame) << BigInt(12)) | BigInt(table ? 0b11 : 0b01);
	const slot = (va: bigint, shift: number) =>
		Number((va >> BigInt(shift)) & BigInt(0x1_ff)) * 8;
	const pageWith = (at: number, descriptor: bigint) => {
		const b = Buffer.alloc(0x10_00);
		b.writeBigUInt64LE(descriptor, at);
		return b;
	};
	const activeAt = (a: bigint, frame: number): Entry => {
		const e: Entry = [...ACTIVE];
		e[1] = a;
		e[5] = BigInt(0x4_00_00_00_00_00_00) | BigInt(frame);
		return e;
	};
	const scanPages = (list: Entry[], pages: Map<number, Buffer>) => {
		const { l, scan } = scanOf([...list, ...ends], RAM, () => true);
		checkPtes(
			scan,
			l,
			buildSource((pfn) => pages.get(pfn) ?? null, Root),
		);
		return scan;
	};

	const large = q("fffffefc'00f7b000");
	const largeCase = (a: bigint, over = pteTo(RAM, false)) =>
		scanPages(
			[activeAt(a, RAM + 1), activeAt(ownerOf(ownerOf(large)), 0)],
			new Map([
				[RAM + 1, pageWith(Number(ownerOf(large) & BigInt(0xf_ff)), over)],
				[Root, Buffer.alloc(0x10_00)],
			]),
		);

	it("counts the 8 Dec entry 0x880000, under a large page whose entry in PteFrame maps it (#7614)", () => {
		const scan = largeCase(large);
		expect(scan.ptes).toMatchObject({ mapped: 1, large: 1, absent: 0 });
		expect(scan.flagged).toEqual([]);
	});

	it("flags an entry whose PteFrame holds a page-table entry, not a large page, over its PTE", () => {
		const scan = largeCase(large, pteTo(RAM, true));
		expect(scan.flagged.map((f) => f.reasons)).toEqual([
			[`the large-page entry over its PTE, 00000008'80000003, does not map it`],
		]);
	});

	const BitReasons: [number, number, RegExp][] = [
		[12, 20, /^the large-page entry over its PTE/],
		[21, 38, /^its PteFrame holds neither/],
		[39, 47, /^its PteAddress is not mapped$/],
	];
	it.each(
		BitReasons.flatMap(([from, to, why]) =>
			Array.from({ length: to - from + 1 }, (_, i) => [from + i, why] as const),
		),
	)("flags a PteAddress whose bit %i alone changed", (bit, why) => {
		const scan = largeCase(large ^ (BigInt(1) << BigInt(bit)));
		expect(scan.ptes.mapped).toBe(0);
		expect(scan.flagged.map((f) => [f.pfn, f.offset])).toEqual([
			[BigInt(RAM), 8],
		]);
		expect(scan.flagged[0]?.reasons).toEqual([expect.stringMatching(why)]);
	});

	const proto = q("ffff940f'fb202050");
	const protoCase = (descriptor: bigint) => {
		const block = RAM + 0x2_00;
		const leaf = block + Number((proto >> BigInt(12)) & BigInt(0x1_ff));
		return scanPages(
			[activeAt(proto, RAM + 1)],
			new Map([
				[Root, pageWith(slot(proto, 39), pteTo(RAM + 0x11, true))],
				[RAM + 0x11, pageWith(slot(proto, 30), pteTo(RAM + 0x12, true))],
				[RAM + 0x12, pageWith(slot(proto, 21), pteTo(block, false))],
				[leaf, pageWith(Number(proto & BigInt(0xf_ff)), descriptor)],
			]),
		);
	};

	it("walks the 8 Dec prototype PTE of 0x819fc, outside the PTE self-map, from DirectoryTableBase (#7614)", () => {
		const scan = protoCase(pteTo(RAM, true));
		expect(scan.ptes).toMatchObject({ mapped: 1, large: 0, absent: 0 });
		expect(scan.flagged).toEqual([]);
	});

	it("flags a walked PTE that maps another page", () => {
		const scan = protoCase(pteTo(RAM + 5, true));
		expect(scan.flagged.map((f) => f.reasons)).toEqual([
			["its PTE maps 0x880005"],
		]);
	});
});

describe("chunks", () => {
	it("splits each run into reads of at most 0x10000 entries", () => {
		const c = chunks(layoutOf());
		expect(c[0]).toMatchObject({ first: BigInt(0x1_00), count: BigInt(0x10) });
		expect(c).toHaveLength(1 + 0xb8);
		expect(c[1]?.address).toBe(
			q("ffffe980'00000000") + BigInt(FIRST) * BigInt(0x30),
		);
	});
});

describe("formatReport", () => {
	it("names the flagged qword, its field and whether an earlier scan had it", () => {
		const l = layoutOf();
		const scan = emptyScan(l, { why: "the dump is not a bitmap dump" });
		const bytes = entries([DEC_8, ...ends]);
		scanInto(scan, l, BigInt(0x1_00), bytes);
		revisitInto(scan, l, BigInt(0x1_00), bytes);
		const text = formatReport(scan, {
			dump: "MEMORY-120826.DMP",
			earlier: new Set(["0x100"]),
		});
		expect(text).toContain("Flagged qwords: **1**");
		expect(text).toContain(
			"Page tables: not read, the dump is not a bitmap dump",
		);
		expect(text).toMatch(
			/\| 0x100 \|.*\| \+0x08 \| `6f3fe8e2'82a6c5e7` \|.*\| yes \|/,
		);
	});
});
