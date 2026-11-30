const DAY_MS = 24 * 60 * 60 * 1000;
// guess, #5366
const WINDOW_MS = 7 * DAY_MS;
const MIN_SAMPLES = 30;
// guess, #5362
const PERCENTILE = 0.99;

/** @typedef {"named" | "touched"} PartKind */

/**
 * @param {unknown} kind
 * @returns {PartKind | null}
 */
const partKindOf = (kind) =>
	kind === "named" || kind === "touched" ? kind : null;

/**
 * @param {{ kind: string, source: string } | null | undefined} route
 * @returns {PartKind | null}
 */
const partKindOfRoute = (route) =>
	!route || route.source === "adopt" ? null : partKindOf(route.kind);

// guess, #5366
const BUCKETS = /** @type {const} */ ([
	{ label: "1", max: 1 },
	{ label: "2-4", max: 4 },
	{ label: "5-20", max: 20 },
	{ label: "21-120", max: 120 },
	// guess, #5994
	{ label: ">120", max: Number.POSITIVE_INFINITY },
]);

/**
 * @param {number} files
 * @returns {string | null}
 */
function bucketOf(files) {
	if (!Number.isInteger(files) || files < 1) return null;
	return BUCKETS.find((b) => files <= b.max)?.label ?? null;
}

/**
 * @param {number[]} values
 * @param {number} p
 */
function nearestRank(values, p) {
	const sorted = [...values].sort((a, b) => a - b);
	const rank = Math.max(1, Math.ceil(p * sorted.length));
	return /** @type {number} */ (sorted[rank - 1]);
}

/**
 * @typedef {{ kind?: unknown, wholeSlot?: unknown, resolvedFiles?: unknown,
 *   startedAt?: unknown, at?: unknown,
 *   memory?: { peaksMiB?: { sum?: unknown, wrapper?: unknown } } | null }} LedgerLine
 * @typedef {{ kind: PartKind, sizedBy: PartKind, p99Mb: number, samples: number, bucket: string, wrapperGapMb?: number }} PartPeak
 */

/** @typedef {import("./peak-tripwire.js").Fallback["cause"] | "thin" | "unread" | "unsized" | "untold"} LadderCause */

/**
 * @typedef {{ mode: "peak", kind: PartKind, sizedBy: PartKind, bucket: string, p99Mb: number, rungMb: number, climbMb: number, samples: number, wrapperGapMb?: number }
 *   | { mode: "ladder", cause: LadderCause, kind?: PartKind, bucket?: string, rungMb: number, climbMb: number, capMb?: number }} PartAdmission
 */

/** @typedef {Pick<Extract<PartAdmission, { mode: "peak" }>, "kind" | "sizedBy" | "bucket" | "p99Mb" | "samples" | "wrapperGapMb">} PeakCharge */

/**
 * @param {PartAdmission | null | undefined} a
 * @returns {a is Extract<PartAdmission, { mode: "ladder" }> & { capMb: number }}
 */
const isCapped = (a) => a?.mode === "ladder" && a.capMb !== undefined;

/**
 * @param {PeakCharge} peak
 */
const peakClause = ({
	kind,
	sizedBy,
	bucket,
	p99Mb,
	samples,
	wrapperGapMb = 0,
}) =>
	sizedBy === kind
		? `a ${kind} part-suite of ${bucket} file(s), whose p99 peak over ${samples} runs in ${WINDOW_MS / DAY_MS} days is ${p99Mb} MB (#5366)`
		: `a ${kind} part-suite of ${bucket} file(s), charged ${p99Mb} MB: the p99 peak of ${samples} ${sizedBy} runs of that size in ${WINDOW_MS / DAY_MS} days, plus ${wrapperGapMb} MB its wrapper's median peak runs above theirs, its own kind having under ${MIN_SAMPLES} (#5994)`;

/** @param {PartKind} kind @returns {PartKind} */
const siblingOf = (kind) => (kind === "named" ? "touched" : "named");

/**
 * @typedef {Record<PartKind, number[]>} ByKind
 * @param {readonly LedgerLine[]} lines
 * @param {{ bucket: string, now: number }} at
 * @returns {{ peaks: ByKind, wrappers: ByKind }}
 */
function samplesOf(lines, { bucket, now }) {
	const since = now - WINDOW_MS;
	/** @type {ByKind} */
	const peaks = { named: [], touched: [] };
	/** @type {ByKind} */
	const wrappers = { named: [], touched: [] };
	for (const line of lines) {
		const lineKind = partKindOf(line.kind);
		if (lineKind === null || line.wholeSlot !== false) continue;
		const started = Date.parse(String(line.startedAt ?? line.at));
		if (!(started >= since && started <= now)) continue;
		const { sum, wrapper } = line.memory?.peaksMiB ?? {};
		if (isMb(wrapper)) wrappers[lineKind].push(wrapper);
		if (isMb(sum) && bucketOf(Number(line.resolvedFiles)) === bucket)
			peaks[lineKind].push(sum);
	}
	return { peaks, wrappers };
}

/**
 * @param {readonly LedgerLine[]} lines
 * @param {{ kind: PartKind, files: number, now: number }} run
 * @returns {PartPeak | null}
 */
function partSuitePeak(lines, { kind, files, now }) {
	const bucket = bucketOf(files);
	if (bucket === null) return null;
	const { peaks, wrappers } = samplesOf(lines, { bucket, now });
	const own = peaks[kind];
	if (own.length >= MIN_SAMPLES) return sized(kind, kind, own, bucket);
	const sibling = siblingOf(kind);
	const lent = peaks[sibling];
	const comparable = [wrappers[kind], wrappers[sibling]].every(
		(w) => w.length >= MIN_SAMPLES,
	);
	if (lent.length < MIN_SAMPLES || !comparable) return null;
	const wrapperGapMb = Math.max(
		0,
		median(wrappers[kind]) - median(wrappers[sibling]),
	);
	const lentPeak = sized(kind, sibling, lent, bucket);
	const borrowed = {
		...lentPeak,
		p99Mb: lentPeak.p99Mb + wrapperGapMb,
		wrapperGapMb,
	};
	if (own.length === 0) return borrowed;
	const thin = sized(kind, kind, own, bucket);
	return thin.p99Mb > borrowed.p99Mb ? thin : borrowed;
}

/**
 * @param {unknown} mb
 * @returns {mb is number}
 */
const isMb = (mb) => typeof mb === "number" && Number.isFinite(mb);

/** @param {number[]} values */
const median = (values) => nearestRank(values, 0.5);

/**
 * @param {PartKind} kind
 * @param {PartKind} sizedBy
 * @param {number[]} peaks
 * @param {string} bucket
 * @returns {PartPeak}
 */
const sized = (kind, sizedBy, peaks, bucket) => ({
	kind,
	sizedBy,
	p99Mb: nearestRank(peaks, PERCENTILE),
	samples: peaks.length,
	bucket,
});

module.exports = {
	isCapped,
	bucketOf,
	partKindOf,
	partKindOfRoute,
	partSuitePeak,
	peakClause,
};
