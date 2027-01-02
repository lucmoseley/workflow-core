import os from "node:os";
import path from "node:path";
import { hostRoot } from "./host-root.js";
import type { chargeMb } from "./launch-charge.js";
import { lastEntry } from "./list-entry.mts";
import { MEMORY_MAX_BYTES } from "./session-scope.js";

interface QueueKind {
	queueName: string;
	fallbackMb: (charge: typeof chargeMb) => number;
	plural: string;
	placeKind: string | undefined;
	countsForEveryKind?: true;
	countsOwnClimb?: true;
	reserve?: {
		field: `${string}Mb`;
		term: string;
		holding: string;
		queueNoun: string;
		apartFromSessionDraw?: true;
	};
}

const KIND_TABLE = {
	suite: {
		queueName: "wfc-suite-queue",
		fallbackMb: (charge) => charge({ kind: "suite" }),
		plural: "suites",
		placeKind: undefined,
		countsForEveryKind: true,
	},
	tsc: {
		queueName: "wfc-tsc-queue",
		fallbackMb: (charge) => charge({ kind: "tsc", root: hostRoot() }),
		plural: "type-checks",
		placeKind: "tsc",
	},
	browser: {
		queueName: "wfc-browser-queue",
		fallbackMb: (charge) => charge({ kind: "browser" }),
		plural: "browser checks",
		placeKind: "browser check",
		countsOwnClimb: true,
		reserve: {
			field: "browserMb",
			term: "browser check",
			holding: "the browser checks running",
			queueNoun: "browser-check",
		},
	},
	large: {
		queueName: "wfc-large-queue",
		fallbackMb: () => MEMORY_MAX_BYTES / 1024 ** 2,
		plural: "large jobs",
		placeKind: "large job",
		reserve: {
			field: "largeMb",
			term: "large job",
			holding: "the large job running",
			queueNoun: "large-job",
			apartFromSessionDraw: true,
		},
	},
} as const satisfies Record<string, QueueKind>;

type QueueKindId = keyof typeof KIND_TABLE;
export type ReservedKindId = {
	[K in QueueKindId]: (typeof KIND_TABLE)[K] extends { reserve: object }
		? K
		: never;
}[QueueKindId];
export type ReservedField =
	(typeof KIND_TABLE)[ReservedKindId]["reserve"]["field"];

export const QUEUE_KINDS: Readonly<Record<QueueKindId, QueueKind>> = KIND_TABLE; // ruling:R8756-1

const IDS = Object.keys(KIND_TABLE) as QueueKindId[];

export const RESERVED_KINDS = IDS.flatMap((id) => {
	const kind = KIND_TABLE[id];
	return "reserve" in kind
		? [{ id: id as ReservedKindId, ...kind.reserve }]
		: [];
});

export const QUEUE_NAMES: readonly string[] = IDS.map(
	(id) => KIND_TABLE[id].queueName,
);

export const queueDirOf = (id: QueueKindId): string =>
	path.join(os.tmpdir(), KIND_TABLE[id].queueName);

export const kindOfQueue = (queueName: string): QueueKind | undefined =>
	Object.values(QUEUE_KINDS).find((kind) => kind.queueName === queueName);

export function drawingPhrase(waiting: QueueKindId): string {
	const names = IDS.filter((id) => {
		const { countsForEveryKind, countsOwnClimb } = QUEUE_KINDS[id];
		return id !== waiting || countsForEveryKind || countsOwnClimb;
	}).map((id) => QUEUE_KINDS[id].plural);
	return `${names.slice(0, -1).join(", ")} and ${lastEntry(names, "queue kind a wait counts")}`;
}
