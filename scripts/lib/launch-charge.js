// measured 1,929 MB, the highest of six shard runs, #4592
const SUITE_PEAK_MB = 1929;

// measured 543-1,539 MB over 33 part-suites at 1-5 workers, #3806
const PART_BASE_MB = 380;
// measured 543-1,539 MB over 33 part-suites at 1-5 workers, #3806
const PART_WORKER_MB = 175;
// measured 543-1,539 MB over 33 part-suites at 1-5 workers, #3806
const PART_FILE_MB = 3;

// measured 144-724 MB at 0-8 xdist workers, #4112
const PYTEST_BASE_MB = 150;
// measured 144-724 MB at 0-8 xdist workers, #4112
const PYTEST_WORKER_MB = 75;
// measured 381 MB, #4112
const NODE_TEST_PEAK_MB = 381;
// measured 979 MB cold, #4112
const NEXT_BUILD_PEAK_MB = 979;
// measured 462 MB, rounded up, #5950
const PRECOMMIT_DISPATCH_PEAK_MB = 500;
// measured 1,137 MiB, the highest cgroup memory.peak of 9 staged checks at 1-20 staged files, rounded up, #7304
const STAGED_BIOME_PEAK_MB = 1150;

// measured 2,045 MB (TypeScript 5) and 2,034 MB (7, the highest of 1,122 cold runs in .tsc-peaks.jsonl, rounded up) cgroup memory.peak, #4849 #6353 #6377
const TSC_PEAKS_MB = new Map([
	[5, 2045],
	[7, 2050],
]);
const TSC_PEAK_MB = Math.max(...TSC_PEAKS_MB.values());
// measured 1,585 MB warm max (#6080) plus the 150 MB the cold p90 grew to 1,957 MB in .tsc-peaks.jsonl, rounded up, #6353 #6377
const TSC_WARM_PEAKS_MB = new Map([[7, 1750]]);

// measured 937 MB, the highest of 341 named runs, #3973
const LANDER_CHARGE_MB = { whole: SUITE_PEAK_MB, named: 940 };
// measured 6 files the largest named run sampled, #3973
const NAMED_MEASURED_FILES = 6;

/**
 * @typedef {{ kind: "suite" }
 *   | { kind: "part", files: number, workers: number }
 *   | { kind: "pytest", workers: number }
 *   | { kind: "node-test" }
 *   | { kind: "next-build" }
 *   | { kind: "precommit-dispatch" }
 *   | { kind: "staged-biome" }
 *   | { kind: "tsc", major?: number | null, warm?: boolean }
 *   | { kind: "lander", files: readonly string[], wholeMb?: number }} Launch
 */

/** @param {readonly string[]} files */
const isWholeLanderRun = (files) =>
	files.length === 0 || files.length > NAMED_MEASURED_FILES;

/**
 * @param {number | null | undefined} major
 * @returns {number | null}
 */
const warmTscMb = (major) =>
	(major == null ? undefined : TSC_WARM_PEAKS_MB.get(major)) ?? null;

/**
 * @param {Launch} launch
 * @returns {number}
 */
function chargeMb(launch) {
	switch (launch.kind) {
		case "suite":
			return SUITE_PEAK_MB;
		case "part":
			return Math.min(
				SUITE_PEAK_MB,
				PART_BASE_MB +
					PART_WORKER_MB * launch.workers +
					PART_FILE_MB * launch.files,
			);
		case "pytest":
			return PYTEST_BASE_MB + PYTEST_WORKER_MB * launch.workers;
		case "node-test":
			return NODE_TEST_PEAK_MB;
		case "next-build":
			return NEXT_BUILD_PEAK_MB;
		case "precommit-dispatch":
			return PRECOMMIT_DISPATCH_PEAK_MB;
		case "staged-biome":
			return STAGED_BIOME_PEAK_MB;
		case "tsc":
			return (
				(launch.warm ? warmTscMb(launch.major) : null) ??
				(launch.major == null ? undefined : TSC_PEAKS_MB.get(launch.major)) ??
				TSC_PEAK_MB
			);
		case "lander":
			return isWholeLanderRun(launch.files)
				? (launch.wholeMb ?? LANDER_CHARGE_MB.whole)
				: LANDER_CHARGE_MB.named;
	}
}

module.exports = { chargeMb, isWholeLanderRun, warmTscMb };
