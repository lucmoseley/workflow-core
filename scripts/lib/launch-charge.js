const { browserChargeMb } = require("./browser-charge.mts");
const { coldTscMb, warmTscMb } = require("./tsc-charge.mts");

// measured 2,935 MiB, the highest RSS sum of 80 5-worker runs, rounded up, workflow-core#7516
const SUITE_PEAK_MB = 2950;

// measured 466-2,935 MiB over 912 part-suites at 1-5 workers, workflow-core#7516
const PART_BASE_MB = 860;
// measured 466-2,935 MiB over 912 part-suites at 1-5 workers, workflow-core#7516
const PART_WORKER_MB = 300;
// measured 466-2,935 MiB over 912 part-suites at 1-5 workers, workflow-core#7516
const PART_FILE_MB = 20;

// measured 144-724 MB at 0-8 xdist workers, workflow-core#4112
const PYTEST_BASE_MB = 150;
// measured 144-724 MB at 0-8 xdist workers, workflow-core#4112
const PYTEST_WORKER_MB = 75;
// measured 381 MB, workflow-core#4112
const NODE_TEST_PEAK_MB = 381;
// measured 979 MB cold, workflow-core#4112
const NEXT_BUILD_PEAK_MB = 979;
// measured 462 MB, rounded up, workflow-core#5950
const PRECOMMIT_DISPATCH_PEAK_MB = 500;
// measured 742-845 MB over 6 landing runs at 4 checks at once, rounded up, workflow-core#8309
const LANDING_DISPATCH_PEAK_MB = 850; // ruling:R8309-3
// measured 1,137 MiB, the highest cgroup memory.peak of 9 staged checks at 1-20 staged files, rounded up, workflow-core#7304
const BIOME_PEAK_MB = 1150;

// measured 937 MB, the highest of 341 named runs, workflow-core#3973
const LANDER_CHARGE_MB = { whole: SUITE_PEAK_MB, named: 940 };
// measured 6 files the largest named run sampled, workflow-core#3973
const NAMED_MEASURED_FILES = 6;

/**
 * @typedef {{ kind: "suite" }
 *   | { kind: "part", files: number, workers: number }
 *   | { kind: "pytest", workers: number }
 *   | { kind: "node-test" }
 *   | { kind: "next-build" }
 *   | { kind: "precommit-dispatch", landing?: boolean }
 *   | { kind: "biome" }
 *   | { kind: "tsc", major?: number | null, warm?: boolean, root?: string }
 *   | { kind: "browser", check?: string, root?: string }
 *   | { kind: "lander", files: readonly string[], wholeMb?: number }} Launch
 */

/** @param {readonly string[]} files */
const isWholeLanderRun = (files) =>
	files.length === 0 || files.length > NAMED_MEASURED_FILES;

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
			return launch.landing
				? LANDING_DISPATCH_PEAK_MB
				: PRECOMMIT_DISPATCH_PEAK_MB;
		case "biome":
			return BIOME_PEAK_MB;
		case "tsc":
			return (
				(launch.warm ? warmTscMb(launch.major, launch.root) : null) ??
				coldTscMb(launch.major, launch.root)
			);
		case "browser":
			return browserChargeMb(launch.check, launch.root);
		case "lander":
			return isWholeLanderRun(launch.files)
				? (launch.wholeMb ?? LANDER_CHARGE_MB.whole)
				: LANDER_CHARGE_MB.named;
	}
}

module.exports = { chargeMb, isWholeLanderRun };
