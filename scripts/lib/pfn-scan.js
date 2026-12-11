// workflow-core#5804

const { entryAt } = require("./list-entry.mts");
const { requiredGroup } = require("./regex-group.mts");

/**
 * @typedef {{pos: number, bits: number}} BitField
 * @typedef {{base: bigint, count: bigint}} Run
 * @typedef {{u1: number, pteAddress: number, u2: number, u4: number}} Offsets
 * @typedef {{database: bigint, entrySize: number, pteBase: bigint,
 *   offsets: Offsets, location: BitField & {byte: number},
 *   reading: BitField & {byte: number}, flink: BitField,
 *   blink: BitField, fields: Record<string, BitField>, pteValid: BitField,
 *   pteNotLarge: BitField, pteFrame: BitField, runs: Run[]}} Layout
 * @typedef {{pfn: bigint, address: bigint, offset: number, qword: bigint,
 *   reasons: string[]}} Flagged
 * @typedef {{n: number, pfn: Float64Array, frame: Float64Array,
 *   address: BigUint64Array}} PteChecks
 * @typedef {{mapped: number, large: number, absent: number,
 *   noPte: number, unread: string | null}} PteTally
 * @typedef {(pfn: number) => Buffer | null} ReadPage
 * @typedef {{readPage: ReadPage, directoryTableBase: bigint}} PageSource
 * @typedef {{readPage: ReadPage, root: bigint}} Walk
 * @typedef {{pfn: bigint, a: bigint}} PteEntry
 * @typedef {{entries: bigint, read: bigint, flagged: Flagged[],
 *   index: Map<string, Flagged>, patterns: Map<bigint, number>,
 *   present: (pfn: number) => boolean, checks: PteChecks, owners: Map<number, bigint | null>,
 *   ptes: PteTally}} Scan
 */

const MARK = "@@";
// guess, workflow-core#5735: its 4,095 neighbours used six patterns, each many times over
const RARE_PATTERN = 3;

/** @param {string} text */
function hex(text) {
	return BigInt(`0x${text.replace(/`/g, "")}`);
}

/**
 * @param {string} out
 * @returns {Record<string, string>}
 */
function sections(out) {
	/** @type {Record<string, string>} */
	const found = {};
	const re = new RegExp(`^.*?${MARK}(\\w+)\\s*$`, "gm");
	const marks = [...out.matchAll(re)];
	marks.forEach((m, i) => {
		const end = marks[i + 1]?.index ?? out.length;
		found[requiredGroup(m, 1, re)] = out.slice(
			(m.index ?? 0) + m[0].length,
			end,
		);
	});
	return found;
}

/** @param {string} name */
const echo = (name) => `.echo ${MARK}${name}`;

const IDENTITY_COMMANDS = [echo("lmi"), "!lmi nt", echo("end"), "q"];

/**
 * @param {string} out
 * @returns {{pdb: string, key: string} | {why: string}}
 */
function parseIdentity(out) {
	const re = /GUID: \{([0-9A-Fa-f-]+)\}\s+Age: ([0-9A-Fa-f]+), Pdb: (\S+)/;
	const m = re.exec(sections(out).lmi ?? "");
	if (!m) return { why: "`!lmi nt` printed no CODEVIEW GUID" };
	const guid = requiredGroup(m, 1, re).replace(/-/g, "");
	return {
		pdb: requiredGroup(m, 3, re),
		key: `${guid}${requiredGroup(m, 2, re)}`.toUpperCase(),
	};
}

// guess, workflow-core#5804: the 24 Nov dump has 15 runs
const MAX_RUNS = 64;

const LAYOUT_COMMANDS = [
	echo("db"),
	"? poi(nt!MmPfnDatabase)",
	echo("size"),
	"?? sizeof(nt!_MMPFN)",
	echo("top"),
	"dt nt!_MMPFN",
	echo("u1"),
	"dt nt!_MMPFN u1.",
	echo("u2"),
	"dt nt!_MMPFN u2.",
	echo("e1"),
	"dt nt!_MMPFN u3.e1.",
	echo("u4"),
	"dt nt!_MMPFN u4.",
	echo("pte"),
	"dt nt!_MMPTE_HARDWARE Valid NotLargePage PageFrameNumber",
	echo("ptebase"),
	"? poi(nt!MmPteBase)",
	echo("nruns"),
	"dd poi(nt!MmPhysicalMemoryBlock) L1",
	echo("runs"),
	`dq poi(nt!MmPhysicalMemoryBlock)+10 L${(MAX_RUNS * 2).toString(16)}`,
	echo("end"),
	"q",
];

/**
 * @param {string} text
 * @returns {bigint[]}
 */
function dumpWords(text) {
	/** @type {bigint[]} */
	const words = [];
	for (const line of text.split("\n")) {
		const cols = line.trim().split(/\s+/);
		if (cols.length < 2 || !/^[0-9a-f]+`[0-9a-f]+$/i.test(cols[0] ?? ""))
			continue;
		for (const c of cols.slice(1)) {
			if (!/^[0-9a-f`]+$/i.test(c)) break;
			words.push(hex(c));
		}
	}
	return words;
}

/** @param {string} text @returns {Record<string, BitField>} */
function parseFields(text) {
	/** @type {Record<string, BitField>} */
	const fields = {};
	const re = /\+0x[0-9a-f]+ (\w+) +: Pos (\d+), (\d+) Bits?/g;
	for (const m of text.matchAll(re))
		fields[requiredGroup(m, 1, re)] = {
			pos: Number(requiredGroup(m, 2, re)),
			bits: Number(requiredGroup(m, 3, re)),
		};
	return fields;
}

/** @param {string} text @returns {Record<string, number>} */
function parseOffsets(text) {
	/** @type {Record<string, number>} */
	const offsets = {};
	const re = /\+(0x[0-9a-f]+) (\w+) +:/g;
	for (const m of text.matchAll(re))
		offsets[requiredGroup(m, 2, re)] = Number(requiredGroup(m, 1, re));
	return offsets;
}

/**
 * @param {string} countText
 * @param {string} runsText
 * @returns {Run[] | {why: string}}
 */
function parseRuns(countText, runsText) {
	const [n] = dumpWords(countText);
	const words = dumpWords(runsText);
	const count = Number(n ?? BigInt(0));
	if (count === 0 || count > MAX_RUNS || words.length < count * 2)
		return { why: `MmPhysicalMemoryBlock read ${count} runs` };
	/** @type {Run[]} */
	const runs = [];
	for (let i = 0; i < count; i++)
		runs.push({
			base: words[i * 2] ?? BigInt(0),
			count: words[i * 2 + 1] ?? BigInt(0),
		});
	return runs;
}

const EVALUATED = /Evaluate expression: .* = ([0-9a-f`]+)/i;
const MISSING = {
	why: "_MMPFN or _MMPTE_HARDWARE lacks a field the scan reads",
};

/**
 * @param {number} at
 * @param {BitField} f
 * @returns {BitField & {byte: number}}
 */
const inByte = (at, f) => ({
	byte: at + Math.floor(f.pos / 8),
	pos: f.pos % 8,
	bits: f.bits,
});

/**
 * @param {(name: string) => string} at
 * @returns {Pick<Layout, "offsets" | "location" | "reading" | "flink" | "blink" | "fields"
 *   | "pteValid" | "pteNotLarge" | "pteFrame"> | {why: string}}
 */
function parseShape(at) {
	const { u1, PteAddress: pteAddress, u2, u3, u4 } = parseOffsets(at("top"));
	const { e1 } = parseOffsets(at("e1"));
	const { PageLocation: location, ReadInProgress: reading } = parseFields(
		at("e1"),
	);
	const { Flink: flink } = parseFields(at("u1"));
	const { Blink: blink } = parseFields(at("u2"));
	const {
		Valid: pteValid,
		NotLargePage: pteNotLarge,
		PageFrameNumber: pteFrame,
	} = parseFields(at("pte"));
	const fields = parseFields(at("u4"));
	if (u1 === undefined || pteAddress === undefined || u2 === undefined)
		return MISSING;
	if (u3 === undefined || u4 === undefined || e1 === undefined) return MISSING;
	if (!location || !reading || !flink || !blink) return MISSING;
	if (!pteValid || !pteNotLarge || !pteFrame) return MISSING;
	if (!fields.PteFrame || !fields.Partition)
		return { why: "_MMPFN u4 has no PteFrame or Partition field" };
	return {
		offsets: { u1, pteAddress, u2, u4 },
		location: inByte(u3 + e1, location),
		reading: inByte(u3 + e1, reading),
		flink,
		blink,
		fields,
		pteValid,
		pteNotLarge,
		pteFrame,
	};
}

/**
 * @param {string} out
 * @returns {Layout | {why: string}}
 */
function parseLayout(out) {
	const s = sections(out);
	/** @param {string} name */
	const at = (name) => s[name] ?? "";
	const sizeRe = /unsigned int64 (0x[0-9a-f]+)/i;
	const db = EVALUATED.exec(at("db"));
	const pteBase = EVALUATED.exec(at("ptebase"));
	const size = sizeRe.exec(at("size"));
	if (!db || !size)
		return { why: "the kernel symbols gave no MmPfnDatabase or _MMPFN" };
	if (!pteBase) return { why: "the kernel symbols gave no MmPteBase" };
	const shape = parseShape(at);
	if ("why" in shape) return shape;
	const runs = parseRuns(at("nruns"), at("runs"));
	if ("why" in runs) return runs;
	return {
		database: hex(requiredGroup(db, 1, EVALUATED)),
		entrySize: Number(requiredGroup(size, 1, sizeRe)),
		pteBase: hex(requiredGroup(pteBase, 1, EVALUATED)),
		...shape,
		runs,
	};
}

/** @param {number} bits */
const allOnes = (bits) => (BigInt(1) << BigInt(bits)) - BigInt(1);

/**
 * @param {bigint} value
 * @param {BitField} f
 */
const field = (value, f) => (value >> BigInt(f.pos)) & allOnes(f.bits);

/**
 * @param {bigint} pfn
 * @param {Run[]} runs
 */
const isRam = (pfn, runs) =>
	runs.some((r) => pfn >= r.base && pfn < r.base + r.count);

/** @param {BitField} pteFrame */
const patternShift = (pteFrame) => BigInt(pteFrame.pos + pteFrame.bits);

// measured, workflow-core#7599: _MMLISTS in ntkrnlmp.pdb
const LIST_STATES = new Set([0, 1, 2, 3, 4]);
const BAD_STATE = 5;
const ACTIVE_STATE = 6;
// measured, workflow-core#7599: sizeof(_MMPTE) in ntkrnlmp.pdb
const PTE_BYTES = BigInt(8);
const BIT63 = BigInt(1) << BigInt(63);
// guess, workflow-core#7599
const FIRST_CHECKS = 1 << 16;

/**
 * @param {Layout} layout
 * @param {{present: (pfn: number) => boolean} | {why: string}} [physical]
 * @returns {Scan}
 */
function emptyScan(layout, physical = { present: () => false }) {
	return {
		entries: layout.runs.reduce((n, r) => n + r.count, BigInt(0)),
		read: BigInt(0),
		flagged: [],
		index: new Map(),
		patterns: new Map(),
		present: "why" in physical ? () => false : physical.present,
		checks: {
			n: 0,
			pfn: new Float64Array(FIRST_CHECKS),
			frame: new Float64Array(FIRST_CHECKS),
			address: new BigUint64Array(FIRST_CHECKS),
		},
		owners: new Map(),
		ptes: {
			mapped: 0,
			large: 0,
			absent: 0,
			noPte: 0,
			unread: "why" in physical ? physical.why : null,
		},
	};
}

/**
 * @param {Scan} scan
 * @param {Layout} layout
 * @param {{pfn: bigint, offset: number, qword: bigint}} hit
 * @param {string} reason
 */
function flag(scan, layout, { pfn, offset, qword }, reason) {
	const key = `${pfn}:${offset}`;
	const known = scan.index.get(key);
	if (known) {
		known.reasons.push(reason);
		return;
	}
	const f = {
		pfn,
		address: layout.database + pfn * BigInt(layout.entrySize),
		offset,
		qword,
		reasons: [reason],
	};
	scan.flagged.push(f);
	scan.index.set(key, f);
}

// measured, workflow-core#7599: bit 63 is clear on combined pages, and 0x8000000000000000 sits on zeroed ones
/**
 * @param {bigint} a
 * @param {Layout} layout
 */
function pteAddressWhy(a, layout) {
	const rest = a & (BIT63 - BigInt(1));
	if (rest === BigInt(0)) return null;
	const width = layout.pteFrame.pos + layout.pteFrame.bits;
	if (rest >> BigInt(width) !== allOnes(63 - width))
		return "PteAddress is not a kernel address";
	if (a % PTE_BYTES !== BigInt(0)) return "PteAddress is not 8-byte aligned";
	return null;
}

// measured, workflow-core#7599: list-head links reach down to 0xffffff7fe in both crash dumps
const HEAD_LINKS = BigInt(0x10_00);

// measured, workflow-core#7599: list links of 0 and 1 in both crash dumps
/**
 * @param {string} name
 * @param {bigint} qword
 * @param {BitField} f
 * @param {Run[]} runs
 */
function linkWhy(name, qword, f, runs) {
	const v = field(qword, f);
	if (v <= BigInt(1) || v > allOnes(f.bits) - HEAD_LINKS || isRam(v, runs))
		return null;
	return `${name} 0x${v.toString(16)} is not RAM or a list head`;
}

/**
 * @param {Layout} layout
 * @param {bigint} u4
 * @returns {string[]}
 */
function u4Reasons(layout, u4) {
	const { PteFrame: pte, Partition: part, Unused1: unused } = layout.fields;
	if (!pte || !part) return [];
	const reasons = [];
	const frame = field(u4, pte);
	if (isFrame(layout, frame) && !isRam(frame, layout.runs))
		reasons.push(`PteFrame 0x${frame.toString(16)} is not RAM`);
	const partition = field(u4, part);
	if (partition !== BigInt(0))
		reasons.push(`Partition 0x${partition.toString(16)}`);
	if (unused && field(u4, unused) !== BigInt(0)) reasons.push("Unused1 set");
	const top = Math.max(
		...Object.values(layout.fields).map((f) => f.pos + f.bits),
	);
	if (top < 64 && u4 >> BigInt(top) !== BigInt(0))
		reasons.push(`bits ${top}–63 set, which no field names`);
	return reasons;
}

/**
 * @param {Layout} layout
 * @param {bigint} frame
 */
function isFrame(layout, frame) {
	const pte = layout.fields.PteFrame;
	if (!pte) return false;
	// measured, workflow-core#5804: 118,594 entries in the 24 Nov dump carry the frame 0xffffffffe
	const sentinel = allOnes(pte.bits) - BigInt(1);
	return frame !== BigInt(0) && frame < sentinel;
}

/**
 * @param {PteChecks} checks
 * @param {bigint} pfn
 * @param {bigint} frame
 * @param {bigint} address
 */
function pushCheck(checks, pfn, frame, address) {
	if (checks.n === checks.pfn.length) {
		const pfns = new Float64Array(checks.n * 2);
		const frames = new Float64Array(checks.n * 2);
		const addresses = new BigUint64Array(checks.n * 2);
		pfns.set(checks.pfn);
		frames.set(checks.frame);
		addresses.set(checks.address);
		Object.assign(checks, { pfn: pfns, frame: frames, address: addresses });
	}
	checks.pfn[checks.n] = Number(pfn);
	checks.frame[checks.n] = Number(frame);
	checks.address[checks.n] = address;
	checks.n++;
}

/**
 * @param {Scan} scan
 * @param {Layout} layout
 * @param {{pfn: bigint, u4: bigint}} entry
 * @param {bigint} a
 */
function queuePte(scan, layout, { pfn, u4 }, a) {
	const pte = layout.fields.PteFrame;
	const frame = pte ? field(u4, pte) : BigInt(0);
	const named = (a & BIT63) !== BigInt(0) && a !== BIT63;
	if (!named || !isFrame(layout, frame) || !isRam(frame, layout.runs)) {
		scan.ptes.noPte++;
		return;
	}
	if (!scan.present(Number(frame))) {
		scan.ptes.absent++;
		return;
	}
	pushCheck(scan.checks, pfn, frame, a);
	scan.owners.set(Number(frame), null);
}

/**
 * @param {Scan} scan
 * @param {Layout} layout
 * @param {{bytes: Buffer, at: number, pfn: bigint, u4: bigint}} entry
 */
function checkByState(scan, layout, entry) {
	const { bytes, at, pfn } = entry;
	const { offsets, location } = layout;
	/** @param {BitField & {byte: number}} f */
	const bits = (f) =>
		((bytes[at + f.byte] ?? 0) >> f.pos) & Number(allOnes(f.bits));
	const state = bits(location);
	if (state === BAD_STATE) return;
	/** @param {number} offset @param {string | null} reason */
	const check = (offset, reason) => {
		const qword = bytes.readBigUInt64LE(at + offset);
		if (reason) flag(scan, layout, { pfn, offset, qword }, reason);
	};
	const a = bytes.readBigUInt64LE(at + offsets.pteAddress);
	const why = pteAddressWhy(a, layout);
	check(offsets.pteAddress, why);
	if (LIST_STATES.has(state)) {
		const u1 = bytes.readBigUInt64LE(at + offsets.u1);
		if (!bits(layout.reading))
			check(offsets.u1, linkWhy("Flink", u1, layout.flink, layout.runs));
		const u2 = bytes.readBigUInt64LE(at + offsets.u2);
		check(offsets.u2, linkWhy("Blink", u2, layout.blink, layout.runs));
	} else if (state === ACTIVE_STATE && !why) queuePte(scan, layout, entry, a);
}

/**
 * @param {Scan} scan
 * @param {Layout} layout
 * @param {bigint} first
 * @param {Buffer} bytes
 */
function scanInto(scan, layout, first, bytes) {
	const pte = layout.fields.PteFrame;
	if (!pte) return;
	const offset = layout.offsets.u4;
	const shift = patternShift(pte);
	const n = Math.floor(bytes.length / layout.entrySize);
	for (let i = 0; i < n; i++) {
		const at = i * layout.entrySize;
		const pfn = first + BigInt(i);
		const u4 = bytes.readBigUInt64LE(at + offset);
		const pattern = u4 >> shift;
		scan.patterns.set(pattern, (scan.patterns.get(pattern) ?? 0) + 1);
		for (const reason of u4Reasons(layout, u4))
			flag(scan, layout, { pfn, offset, qword: u4 }, reason);
		checkByState(scan, layout, { bytes, at, pfn, u4 });
	}
	scan.read += BigInt(n);
}

/**
 * @param {Scan} scan
 * @param {Layout} layout
 * @param {bigint} first
 * @param {Buffer} bytes
 */
function revisitInto(scan, layout, first, bytes) {
	const pte = layout.fields.PteFrame;
	if (!pte) return;
	const { offsets } = layout;
	const shift = patternShift(pte);
	const n = Math.floor(bytes.length / layout.entrySize);
	for (let i = 0; i < n; i++) {
		const at = i * layout.entrySize;
		const pfn = first + BigInt(i);
		if (scan.owners.has(Number(pfn)))
			scan.owners.set(
				Number(pfn),
				bytes.readBigUInt64LE(at + offsets.pteAddress),
			);
		const qword = bytes.readBigUInt64LE(at + offsets.u4);
		const pattern = qword >> shift;
		if ((scan.patterns.get(pattern) ?? 0) > RARE_PATTERN) continue;
		flag(
			scan,
			layout,
			{ pfn, offset: offsets.u4, qword },
			`rare high bits 0x${pattern.toString(16)}`,
		);
	}
}

/**
 * @param {Scan} scan
 * @param {Layout} layout
 * @param {PteEntry} entry
 * @param {string} reason
 */
const flagPte = (scan, layout, { pfn, a }, reason) =>
	flag(
		scan,
		layout,
		{ pfn, offset: layout.offsets.pteAddress, qword: a },
		reason,
	);

/**
 * @param {Scan} scan
 * @param {Layout} layout
 * @param {PteEntry} entry
 * @param {Buffer} page
 */
function mapBack(scan, layout, entry, page) {
	const pageMask = allOnes(layout.pteFrame.pos);
	const d = page.readBigUInt64LE(Number(entry.a & pageMask));
	const valid = field(d, layout.pteValid) === BigInt(1);
	const mapped = field(d, layout.pteFrame);
	if (valid && mapped === entry.pfn) {
		scan.ptes.mapped++;
		return;
	}
	flagPte(
		scan,
		layout,
		entry,
		valid
			? `its PTE maps 0x${mapped.toString(16)}`
			: `its PTE ${qw(d)} is not valid`,
	);
}

/**
 * @param {Layout} layout
 * @param {bigint} a
 */
const ownerOf = (layout, a) =>
	layout.pteBase + field(a, layout.pteFrame) * PTE_BYTES;

/**
 * @param {Layout} layout
 * @param {bigint} a
 */
const isInSelfMap = (layout, a) =>
	a >= layout.pteBase &&
	a - layout.pteBase < PTE_BYTES << BigInt(layout.pteFrame.bits);

/** @param {Layout} layout */
function tableShape(layout) {
	const index = layout.pteFrame.pos - Math.log2(Number(PTE_BYTES));
	return { index, levels: layout.pteFrame.bits / index };
}

/**
 * @param {Layout} layout
 * @param {bigint} d
 */
const isLargePage = (layout, d) =>
	field(d, layout.pteValid) === BigInt(1) &&
	field(d, layout.pteNotLarge) === BigInt(0);

/**
 * @param {Scan} scan
 * @param {Layout} layout
 * @param {PteEntry} entry
 * @param {{page: Buffer, owner: bigint}} table
 */
function largeBack(scan, layout, entry, { page, owner }) {
	const { index, levels } = tableShape(layout);
	let over = ownerOf(layout, entry.a);
	for (let level = 1; level < levels - 1; level++) {
		if (owner === ownerOf(layout, over)) {
			const d = page.readBigUInt64LE(
				Number(over & allOnes(layout.pteFrame.pos)),
			);
			const offset = (entry.a / PTE_BYTES) & allOnes(index * level);
			if (
				isLargePage(layout, d) &&
				field(d, layout.pteFrame) + offset === entry.pfn
			) {
				scan.ptes.mapped++;
				scan.ptes.large++;
			} else
				flagPte(
					scan,
					layout,
					entry,
					`the large-page entry over its PTE, ${qw(d)}, does not map it`,
				);
			return;
		}
		over = ownerOf(layout, over);
	}
	flagPte(
		scan,
		layout,
		entry,
		"its PteFrame holds neither its PTE nor a large-page entry over it",
	);
}

/**
 * @param {Layout} layout
 * @param {Walk} walk
 * @param {bigint} va
 * @returns {{pfn: bigint} | {why: string} | {absent: true}}
 */
function translate(layout, { readPage, root }, va) {
	const { index, levels } = tableShape(layout);
	let table = root;
	for (let level = 0; ; level++) {
		const page = readPage(Number(table));
		if (!page) return { absent: true };
		const below = index * (levels - 1 - level);
		const shift = BigInt(layout.pteFrame.pos + below);
		const d = page.readBigUInt64LE(
			Number(((va >> shift) & allOnes(index)) * PTE_BYTES),
		);
		if (field(d, layout.pteValid) !== BigInt(1))
			return { why: "its PteAddress is not mapped" };
		const frame = field(d, layout.pteFrame);
		if (below === 0 || isLargePage(layout, d))
			return {
				pfn: frame + ((va >> BigInt(layout.pteFrame.pos)) & allOnes(below)),
			};
		table = frame;
	}
}

/**
 * @param {Scan} scan
 * @param {Layout} layout
 * @param {PteEntry} entry
 * @param {Walk} walk
 */
function walkBack(scan, layout, entry, walk) {
	const at = translate(layout, walk, entry.a);
	if ("why" in at) {
		flagPte(scan, layout, entry, at.why);
		return;
	}
	const page = "pfn" in at ? walk.readPage(Number(at.pfn)) : null;
	if (page) mapBack(scan, layout, entry, page);
	else scan.ptes.absent++;
}

/** @param {ReadPage} readPage @returns {ReadPage} */
function cached(readPage) {
	/** @type {Map<number, Buffer | null>} */
	const pages = new Map();
	return (pfn) => {
		if (!pages.has(pfn)) pages.set(pfn, readPage(pfn));
		return pages.get(pfn) ?? null;
	};
}

/**
 * @param {Scan} scan
 * @param {Layout} layout
 * @param {number} i
 * @param {{pageOf: ReadPage, walk: Walk}} reads
 */
function checkOne(scan, layout, i, { pageOf, walk }) {
	const f = entryAt(scan.checks.frame, i, "PTE check frame");
	const entry = {
		pfn: BigInt(entryAt(scan.checks.pfn, i, "PTE check PFN")),
		a: entryAt(scan.checks.address, i, "PTE check address"),
	};
	const owner = scan.owners.get(f);
	const holds = owner === ownerOf(layout, entry.a);
	if (!holds && !isInSelfMap(layout, entry.a)) {
		walkBack(scan, layout, entry, walk);
		return;
	}
	const page = pageOf(f);
	if (!page || owner == null) scan.ptes.absent++;
	else if (holds) mapBack(scan, layout, entry, page);
	else largeBack(scan, layout, entry, { page, owner });
}

/**
 * @param {Scan} scan
 * @param {Layout} layout
 * @param {PageSource} source
 */
function checkPtes(scan, layout, { readPage, directoryTableBase }) {
	const { n, frame } = scan.checks;
	const order = Uint32Array.from({ length: n }, (_, i) => i).sort(
		(x, y) => (frame[x] ?? 0) - (frame[y] ?? 0),
	);
	const walk = {
		readPage: cached(readPage),
		root: field(directoryTableBase, layout.pteFrame),
	};
	let at = -1;
	/** @type {Buffer | null} */
	let page = null;
	/** @param {number} f */
	const pageOf = (f) => {
		if (f !== at) {
			at = f;
			page = readPage(f);
		}
		return page;
	};
	for (const i of order) checkOne(scan, layout, i, { pageOf, walk });
}

// guess, workflow-core#5804
const CHUNK_ENTRIES = BigInt(0x1_00_00);

/**
 * @param {Layout} layout
 * @returns {{first: bigint, count: bigint, address: bigint}[]}
 */
function chunks(layout) {
	const out = [];
	for (const r of layout.runs)
		for (let at = BigInt(0); at < r.count; at += CHUNK_ENTRIES) {
			const count = r.count - at < CHUNK_ENTRIES ? r.count - at : CHUNK_ENTRIES;
			const first = r.base + at;
			out.push({
				first,
				count,
				address: layout.database + first * BigInt(layout.entrySize),
			});
		}
	return out;
}

const QWORD_DIGITS = 16;
// guess, workflow-core#5804: the 24 Nov dump has 8 patterns in all
const PATTERNS_SHOWN = 8;

/** @param {bigint} v */
const hx = (v) => `0x${v.toString(16)}`;
/** @param {bigint} v */
const qw = (v) => {
	const s = v.toString(16).padStart(QWORD_DIGITS, "0");
	return `${s.slice(0, QWORD_DIGITS / 2)}'${s.slice(QWORD_DIGITS / 2)}`;
};
/** @param {number} offset */
const plus = (offset) => `+0x${offset.toString(16).padStart(2, "0")}`;

// guess, workflow-core#5804
const REPORT_ROWS = 40;

/** @param {PteTally} t */
function pteLine(t) {
	if (t.unread !== null) return `- Page tables: not read, ${t.unread}`;
	return `- Page tables: ${t.mapped} active entries' PTEs map back, ${t.large} of them through a large page; not checked: ${t.absent} whose page table is not in the dump, ${t.noPte} whose PteAddress or PteFrame names no PTE`;
}

/**
 * @param {Scan} scan
 * @param {{dump: string, earlier: Set<string>}} context
 */
function formatReport(scan, { dump, earlier }) {
	const pct =
		scan.entries === BigInt(0)
			? 0
			: Number((scan.read * BigInt(10_000)) / scan.entries) / 100;
	const lines = [
		`**PFN scan — \`${dump}\`** (workflow-core#5804, workflow-core#7599, workflow-core#7614)`,
		"",
		`- Entries read: ${scan.read} of ${scan.entries} (${pct}%)`,
		pteLine(scan.ptes),
		`- Flagged qwords: **${scan.flagged.length}**`,
	];
	if (scan.flagged.length > 0) {
		lines.push(
			"",
			"| PFN | Entry | Field | Qword | Why | In an earlier scan |",
			"|---|---|---|---|---|---|",
		);
		for (const f of scan.flagged.slice(0, REPORT_ROWS))
			lines.push(
				`| ${hx(f.pfn)} | \`${qw(f.address)}\` | ${plus(f.offset)} | \`${qw(f.qword)}\` | ${f.reasons.join("; ")} | ${earlier.has(hx(f.pfn)) ? "yes" : "no"} |`,
			);
		if (scan.flagged.length > REPORT_ROWS)
			lines.push(
				"",
				`${scan.flagged.length - REPORT_ROWS} more in the scan's JSON.`,
			);
	}
	const top = [...scan.patterns.entries()].sort((a, b) => b[1] - a[1]);
	lines.push(
		"",
		`High-bit patterns (bits above PteFrame), ${top.length} seen: ${top
			.slice(0, PATTERNS_SHOWN)
			.map(([p, n]) => `${hx(p)} ×${n}`)
			.join(", ")}`,
		"",
		"A live dump of a running system can catch an entry mid-update: an entry counts as damaged only where a later dump shows it too.",
	);
	return lines.join("\n");
}

/** @param {Scan} scan */
const toJson = (scan) => ({
	entries: String(scan.entries),
	read: String(scan.read),
	ptes: scan.ptes,
	flagged: scan.flagged.map((f) => ({
		pfn: hx(f.pfn),
		address: hx(f.address),
		offset: plus(f.offset),
		qword: hx(f.qword),
		reasons: f.reasons,
	})),
	patterns: Object.fromEntries(
		[...scan.patterns.entries()].map(([p, n]) => [hx(p), n]),
	),
});

module.exports = {
	IDENTITY_COMMANDS,
	LAYOUT_COMMANDS,
	checkPtes,
	chunks,
	emptyScan,
	formatReport,
	parseIdentity,
	parseLayout,
	revisitInto,
	scanInto,
	toJson,
};
