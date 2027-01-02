import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);

const chargeMb = (
	ask: Parameters<typeof import("./launch-charge.js").chargeMb>[0],
): number =>
	(
		require("./launch-charge.js") as typeof import("./launch-charge.js")
	).chargeMb(ask);

interface QueueKind {
	queueName: string;
	fallbackMb: () => number;
	plural: string;
	placeKind?: string;
	countsOwnClimb?: true;
	reserve?: {
		field: `${string}Mb`;
		term: string;
		holding: string;
		queueNoun: string;
	};
}

const kinds = {
	suite: {
		queueName: "wfc-suite-queue",
		fallbackMb: () => chargeMb({ kind: "suite" }),
		plural: "suites",
	},
	tsc: {
		queueName: "wfc-tsc-queue",
		fallbackMb: () =>
			chargeMb({
				kind: "tsc",
				root: (
					require("./host-root.js") as typeof import("./host-root.js")
				).hostRoot(),
			}),
		plural: "type-checks",
		placeKind: "tsc",
	},
	browser: {
		queueName: "wfc-browser-queue",
		fallbackMb: () => chargeMb({ kind: "browser" }),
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
		fallbackMb: () =>
			(require("./session-scope.js") as typeof import("./session-scope.js"))
				.MEMORY_MAX_BYTES /
			1024 ** 2,
		plural: "large jobs",
		placeKind: "large job",
		reserve: {
			field: "largeMb",
			term: "large job",
			holding: "the large job running",
			queueNoun: "large-job",
		},
	},
} as const satisfies Record<string, QueueKind>;

export type QueueKindId = keyof typeof kinds;
export type ReservedKindId = {
	[K in QueueKindId]: (typeof kinds)[K] extends { reserve: object } ? K : never;
}[QueueKindId];
export type ReservedField = (typeof kinds)[ReservedKindId]["reserve"]["field"];

export const QUEUE_KINDS: Readonly<Record<QueueKindId, QueueKind>> = kinds; // ruling:R8756-1

const IDS = Object.keys(kinds) as QueueKindId[];

export const RESERVED_KINDS = IDS.flatMap((id) => {
	const kind = kinds[id];
	return "reserve" in kind
		? [{ id: id as ReservedKindId, ...kind.reserve }]
		: [];
});

export const QUEUE_NAMES: readonly string[] = IDS.map(
	(id) => kinds[id].queueName,
);

export const queueDirOf = (id: QueueKindId): string =>
	path.join(os.tmpdir(), kinds[id].queueName);

export const kindOfQueue = (queueName: string): QueueKind | undefined =>
	Object.values(QUEUE_KINDS).find((kind) => kind.queueName === queueName);

export function drawingPhrase(waiting: QueueKindId): string {
	const names = IDS.filter(
		(id) => id === "suite" || id !== waiting || QUEUE_KINDS[id].countsOwnClimb,
	).map((id) => QUEUE_KINDS[id].plural);
	const last = names.pop();
	return `${names.join(", ")} and ${last}`;
}
