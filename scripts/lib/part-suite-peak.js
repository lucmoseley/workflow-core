const DAY_MS = 24 * 60 * 60 * 1000;
// guess, workflow-core#5366
const WINDOW_MS = 7 * DAY_MS;
// guess, workflow-core#5366
const MIN_SAMPLES = 30;
// guess, workflow-core#5994
const MIN_WRAPPER_SAMPLES = 30;
// guess, workflow-core#5362
const PERCENTILE = 0.99;
// measured 0.84% of 1-8 Dec's part-suites over their charge, against 4.98% on the p99 alone, workflow-core#7333
const RECENT_RUNS = 200;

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

// guess, workflow-core#5366
const BUCKETS = /** @type {const} */ ([
	{ label: "1", max: 1 },
	{ label: "2-4", max: 4 },
	{ label: "5-20", max: 20 },
	{ label: "21-120", max: 120 },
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
 * @typedef {{ kind: PartKind, sizedBy: PartKind, p99Mb: number, samples: number, bucket: string, perFileMb: number, wrapperGapMb?: number }} PartPeak
 * @typedef {{ files: number, sum: number }} Sample
 * @typedef {{ kind: PartKind, at: number, files: number, sum: number | null, wrapper: number | null }} RunSample
 */

/** @typedef {import("./peak-tripwire.js").Fallback["cause"] | "thin" | "unread" | "unsized" | "untold"} LadderCause */

/**
 * @typedef {{ mode: "peak", kind: PartKind, sizedBy: PartKind, bucket: string, p99Mb: number, rungMb: number, climbMb: number, samples: number, perFileMb: number, wrapperGapMb?: number }
 *   | { mode: "ladder", cause: LadderCause, kind?: PartKind, bucket?: string, rungMb: number, climbMb: number, capMb?: number }} PartAdmission
 */

/** @typedef {Omit<Extract<PartAdmission, { mode: "peak" }>, "mode" | "rungMb" | "climbMb">} PeakCharge */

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
	perFileMb,
	wrapperGapMb = 0,
}) => {
	const run = `a ${kind} part-suite of ${bucket} file(s)`;
	const days = WINDOW_MS / DAY_MS;
	const peak = `the higher of their p99 peak and the highest of the last ${RECENT_RUNS}, each of those raised ${perFileMb} MB, the bucket's fitted peak per file, for every file this run has over its own (workflow-core#7518)`;
	return sizedBy === kind
		? `${run}, whose ${samples} runs in ${days} days peak at ${p99Mb} MB, ${peak} (workflow-core#5366, workflow-core#7333)`
		: `${run}, charged ${p99Mb} MB: the peak of ${samples} ${sizedBy} runs of that size in ${days} days, ${peak}, plus ${wrapperGapMb} MB its wrapper's median peak runs above theirs, its own kind having under ${MIN_SAMPLES} (workflow-core#5994)`;
};

/**
 * @param {Extract<PartAdmission, { mode: "peak" }>} admission
 * @returns {PeakCharge}
 */
const peakChargeOfAdmission = ({ mode, rungMb, climbMb, ...charge }) => charge;

/**
 * @param {{ p99Mb?: number, capMb?: number | null } | null | undefined} a
 * @returns {number | undefined}
 */
const measuredChargeMb = (a) => a?.p99Mb ?? a?.capMb ?? undefined;

/** @param {PartKind} kind @returns {PartKind} */
const siblingOf = (kind) => (kind === "named" ? "touched" : "named");

/**
 * @param {LedgerLine} line
 * @returns {RunSample | null}
 */
function sampleOf(line) {
	const kind = partKindOf(line.kind);
	if (kind === null || line.wholeSlot !== false) return null;
	const at = Date.parse(String(line.startedAt ?? line.at));
	if (Number.isNaN(at)) return null;
	const { sum, wrapper } = line.memory?.peaksMiB ?? {};
	return {
		kind,
		at,
		files: Number(line.resolvedFiles),
		sum: isMb(sum) ? sum : null,
		wrapper: isMb(wrapper) ? wrapper : null,
	};
}

/**
 * @typedef {Record<PartKind, number[]>} ByKind
 * @param {readonly RunSample[]} runs
 * @param {{ bucket: string, now: number }} at
 * @returns {{ bucketPeaks: Record<PartKind, Sample[]>, allWrappers: ByKind }}
 */
function samplesOf(runs, { bucket, now }) {
	const since = now - WINDOW_MS;
	/** @type {Record<PartKind, Sample[]>} */
	const bucketPeaks = { named: [], touched: [] };
	/** @type {ByKind} */
	const allWrappers = { named: [], touched: [] };
	for (const { kind, at, files, sum, wrapper } of runs) {
		if (at < since || at > now) continue;
		if (wrapper !== null) allWrappers[kind].push(wrapper);
		if (sum !== null && bucketOf(files) === bucket)
			bucketPeaks[kind].push({ files, sum });
	}
	return { bucketPeaks, allWrappers };
}

/**
 * @param {readonly RunSample[]} runs
 * @param {{ kind: PartKind, files: number, now: number }} run
 * @returns {PartPeak | null}
 */
function partSuitePeak(runs, { kind, files, now }) {
	const bucket = bucketOf(files);
	if (bucket === null) return null;
	const { bucketPeaks, allWrappers } = samplesOf(runs, { bucket, now });
	const own = bucketPeaks[kind];
	const charged = { bucket, files };
	if (own.length >= MIN_SAMPLES) return buildPartPeak(kind, kind, own, charged);
	const sibling = siblingOf(kind);
	const lent = bucketPeaks[sibling];
	const comparable = [allWrappers[kind], allWrappers[sibling]].every(
		(w) => w.length >= MIN_WRAPPER_SAMPLES,
	);
	if (lent.length < MIN_SAMPLES || !comparable) return null;
	const wrapperGapMb = Math.max(
		0,
		median(allWrappers[kind]) - median(allWrappers[sibling]),
	);
	const lentPeak = buildPartPeak(kind, sibling, lent, charged);
	const borrowed = {
		...lentPeak,
		p99Mb: lentPeak.p99Mb + wrapperGapMb,
		wrapperGapMb,
	};
	if (own.length === 0) return borrowed;
	const thin = buildPartPeak(kind, kind, own, charged);
	return thin.p99Mb > borrowed.p99Mb ? thin : borrowed;
}

/**
 * @param {unknown} mb
 * @returns {mb is number}
 */
const isMb = (mb) => typeof mb === "number" && Number.isFinite(mb);

/** @param {number[]} values */
const median = (values) => nearestRank(values, 0.5);

/** @param {number[]} peaks */
const p99Of = (peaks) => nearestRank(peaks, PERCENTILE);

/**
 * @param {Sample[]} runs
 */
function leastSquaresMbPerFile(runs) {
	const n = runs.length;
	const meanFiles = runs.reduce((a, s) => a + s.files, 0) / n;
	const meanSum = runs.reduce((a, s) => a + s.sum, 0) / n;
	let cov = 0;
	let spread = 0;
	for (const { files, sum } of runs) {
		cov += (files - meanFiles) * (sum - meanSum);
		spread += (files - meanFiles) ** 2;
	}
	return spread > 0 ? Math.max(0, Math.round(cov / spread)) : 0;
}

/**
 * @param {PartKind} kind
 * @param {PartKind} sizedBy
 * @param {Sample[]} runs
 * @param {{ bucket: string, files: number }} charged
 * @returns {PartPeak}
 */
function buildPartPeak(kind, sizedBy, runs, { bucket, files }) {
	const perFileMb = leastSquaresMbPerFile(runs);
	const raised = runs.map(
		(s) => s.sum + perFileMb * Math.max(0, files - s.files),
	);
	return {
		kind,
		sizedBy,
		p99Mb: Math.max(p99Of(raised), ...raised.slice(-RECENT_RUNS)),
		samples: runs.length,
		bucket,
		perFileMb,
	};
}

module.exports = {
	BUCKETS,
	MIN_SAMPLES,
	WINDOW_MS,
	isCapped,
	bucketOf,
	partKindOf,
	partKindOfRoute,
	partSuitePeak,
	measuredChargeMb,
	peakChargeOfAdmission,
	peakClause,
	p99Of,
	sampleOf,
};
