const { QUEUE_FLAG } = require("./launch-route.js");
const idSeam = require("./session-id.js");
const { runnerTestFileCount, weighFiles } = require("./suite-bounded.js");
const { directMark } = require("./suite-queue.js");

/** @typedef {import("./part-suite-peak.js").PartAdmission} PartAdmission */

/**
 * @param {PartAdmission|null} admitted
 * @param {((words: string[]) => PartAdmission|null)|null} readAdmission
 * @param {{ wholeSlot?: boolean }} weighed
 * @param {string[]|null|undefined} words
 * @returns {PartAdmission|null}
 */
function admissionOf(admitted, readAdmission, weighed, words) {
	if (admitted) return admitted;
	if (!readAdmission || weighed.wholeSlot || idSeam.isLanderRun()) return null;
	return readAdmission(words ?? []);
}

/** @typedef {{ mark: ReturnType<typeof directMark>, admission: PartAdmission|null }} DirectRun */

/**
 * @param {string[]} argv
 * @param {import("./suite-queue.js").QueuedLaunchOptions & { readAdmission?: ((words: string[]) => PartAdmission|null)|null }} options
 * @returns {DirectRun}
 */
function openDirect(argv, options) {
	const files = runnerTestFileCount(argv);
	const { part } = weighFiles(files);
	const admission = part
		? admissionOf(
				null,
				options.readAdmission ?? null,
				{ wholeSlot: false },
				argv,
			)
		: null;
	const mark = directMark({
		weight: { resolvedFiles: files, wholeSlot: !part },
		queueDir: options.queueDir,
		queueFs: options.queueFs,
		pid: options.pid,
		clock: options.clock,
		alive: options.alive,
	});
	if (admission?.mode === "peak") mark.spawned({ chargeMb: admission.p99Mb });
	return { mark, admission };
}

/**
 * @param {string[]} argv
 * @param {(direct: DirectRun|null) => Promise<number>} held
 * @param {Parameters<typeof openDirect>[1] & { onExit?: (leave: () => void) => void }} [options]
 * @returns {Promise<number>}
 */
function openBeforeHold(
	argv,
	held,
	{
		onExit = (leave) => {
			process.once("exit", leave);
		},
		...options
	} = {},
) {
	const direct = argv.includes(QUEUE_FLAG) ? null : openDirect(argv, options);
	if (direct) onExit(direct.mark.leave);
	return held(direct);
}

module.exports = { admissionOf, openBeforeHold, openDirect };
