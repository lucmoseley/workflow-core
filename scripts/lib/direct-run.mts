import { DIRECT_WAIT_ENV, LOAD_NO_HOLD_ENV } from "./cpu-sample.js";
import type { GateDenial } from "./gate-wait.js";
import { describeLimb } from "./gate-wait.js";
import { QUEUE_FLAG } from "./launch-route.js";
import type { PartAdmission } from "./part-suite-peak.js";
import { isLanderRun } from "./session-id.js";
import { runnerTestFileCount, weighFiles } from "./suite-bounded.js";
import type { CarriedWeight } from "./suite-handoff.js";
import type { QueuedLaunchOptions } from "./suite-queue.js";
import {
	defaultQueueDir,
	directMark,
	gateDenies,
	isUnderAdmittedRun,
	readPeerClimbMb,
} from "./suite-queue.js";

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

export type DirectGate = (
	words: string[],
	weight: CarriedWeight | null,
	onAdmission: (admission: PartAdmission) => void,
) => GateDenial | null;

const readDirectGate: DirectGate = (words, weight, onAdmission) =>
	gateDenies(words, undefined, weight, {
		climbMb: readPeerClimbMb(defaultQueueDir()),
		onAdmission,
	});

export function directGateFor(
	env: NodeJS.ProcessEnv = process.env,
	options: Parameters<typeof isUnderAdmittedRun>[0] = {},
): DirectGate | null {
	if (isLanderRun(env) || env.GITHUB_ACTIONS === "true") return null;
	return isUnderAdmittedRun(options) ? null : readDirectGate; // ruling:R8667-2
}

export const buildJoinLine = (denial: GateDenial) =>
	`run-vitest: held on ${describeLimb(denial)} — joining the queue, as a \`${QUEUE_FLAG}\` run would (workflow-core#8667).\n`;

// workflow-core#6038
const noHoldTimeout = (env: NodeJS.ProcessEnv) =>
	env[LOAD_NO_HOLD_ENV] === "1" ? { timeoutMs: 0 } : {}; // ruling:R8667-1

export function joinTimeout(env: NodeJS.ProcessEnv = process.env): {
	timeoutMs?: number;
} {
	const waitMs = Number(env[DIRECT_WAIT_ENV]);
	return {
		...(waitMs > 0 ? { timeoutMs: waitMs } : {}),
		...noHoldTimeout(env),
	};
}
