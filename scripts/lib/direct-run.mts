import { QUEUE_FLAG } from "./launch-route.js";
import type { PartAdmission } from "./part-suite-peak.js";
import { isLanderRun } from "./session-id.js";
import { runnerTestFileCount, weighFiles } from "./suite-bounded.js";
import type { QueuedLaunchOptions } from "./suite-queue.js";
import { directMark } from "./suite-queue.js";

type ReadAdmission = (words: string[]) => PartAdmission | null;

export function admissionOf(
	admitted: PartAdmission | null,
	readAdmission: ReadAdmission | null,
	weighed: { wholeSlot?: boolean },
	words: string[] | null | undefined,
): PartAdmission | null {
	if (admitted) return admitted;
	if (!readAdmission || weighed.wholeSlot || isLanderRun()) return null;
	return readAdmission(words ?? []);
}

export interface DirectRun {
	mark: ReturnType<typeof directMark>;
	admission: PartAdmission | null;
}

interface DirectOptions extends QueuedLaunchOptions {
	readAdmission?: ReadAdmission | null;
}

export function openDirect(argv: string[], options: DirectOptions): DirectRun {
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

export function openBeforeHold(
	argv: string[],
	held: (direct: DirectRun | null) => Promise<number>,
	{
		onExit = (leave) => {
			process.once("exit", leave);
		},
		...options
	}: DirectOptions & { onExit?: (leave: () => void) => void } = {},
): Promise<number> {
	const direct = argv.includes(QUEUE_FLAG) ? null : openDirect(argv, options);
	if (direct) onExit(direct.mark.leave);
	return held(direct);
}
