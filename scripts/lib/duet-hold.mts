import { caught } from "./caught.js";
import { now as clockNow } from "./clock.js";
import { eligibleTickets, type Ticket, type Tree } from "./duet-dispatch.mts";
import {
	isCreditOver,
	isSentToday,
	type MapComment,
	runRecordsOf,
} from "./duet-dispatch-due.mts";
import {
	readMapCommentsAsync,
	readOpenTicketsAsync,
	readTree,
} from "./duet-reads.mts";
import { dataOrThrow, readJson } from "./file-read.js";
import { asObject } from "./json-shape.mts";
import { isLandingRepair } from "./landing-repair.mts";
import { isCoreHost } from "./plugin-state.js";
import { refillPath } from "./refill-dir.js";
import { writeJson } from "./refill-json.js";
import { URGENT_LABEL } from "./urgent-label.js";

// guess, workflow-core#8314
const HOLD_LIMIT_MS = 24 * 3_600_000;

export interface HoldRow {
	readonly number: number;
	readonly takes: string[];
	readonly labels: string[];
	readonly reach: number;
	readonly writeSet?: string[];
}

type HeldSince = Record<string, number>;

export interface HoldPorts {
	readonly now: () => number;
	readonly isCore: (root: string) => boolean;
	readonly comments: (root: string) => Promise<MapComment[]>;
	readonly tickets: (root: string) => Promise<Ticket[]>;
	readonly tree: (root: string) => Tree;
	readonly heldSince: () => HeldSince;
	readonly writeHeldSince: (since: HeldSince) => void;
}

const heldSinceFile = () => refillPath(".refill-duet-held-since.json");

function readHeldSince(): HeldSince {
	const raw = dataOrThrow(readJson(heldSinceFile()));
	if (raw === null) return {};
	const since = asObject(raw);
	if (since === null) throw new Error(`${heldSinceFile()} is not an object`);
	return Object.fromEntries(
		Object.entries(since).map(([n, at]) => {
			if (typeof at !== "number")
				throw new Error(`${heldSinceFile()} dates #${n} with no number`);
			return [n, at];
		}),
	);
}

export const PORTS: HoldPorts = {
	now: clockNow,
	isCore: isCoreHost,
	comments: readMapCommentsAsync,
	tickets: readOpenTicketsAsync,
	tree: readTree,
	heldSince: readHeldSince,
	writeHeldSince: (since) => writeJson(heldSinceFile(), since),
};

const isHoldable = (row: HoldRow): boolean =>
	row.takes.includes("implement") &&
	!row.labels.includes(URGENT_LABEL) &&
	!isLandingRepair(row) &&
	row.reach === 0;

async function readHeld(
	root: string,
	rows: readonly HoldRow[],
	ports: HoldPorts,
): Promise<ReadonlySet<number>> {
	const nowMs = ports.now();
	const holdable = new Set(rows.filter(isHoldable).map((r) => r.number));
	if (holdable.size === 0 || isCreditOver(nowMs) || !ports.isCore(root))
		return new Set();
	const records = runRecordsOf(await ports.comments(root));
	if (isSentToday(records, nowMs)) return new Set();
	const eligible = eligibleTickets(
		(await ports.tickets(root)).filter((t) => holdable.has(t.number)),
		ports.tree(root),
		records.keptLocal,
	);
	const before = ports.heldSince();
	const fresh = eligible.filter((n) => before[n] === undefined);
	const since = {
		...before,
		...Object.fromEntries(fresh.map((n) => [n, nowMs])),
	};
	if (fresh.length > 0) ports.writeHeldSince(since);
	return new Set(
		eligible.filter((n) => nowMs - (since[n] ?? 0) < HOLD_LIMIT_MS),
	);
}

export type DuetHold =
	| { ok: true; held: ReadonlySet<number> }
	| { ok: false; error: string };

export async function readDuetHold(
	root: string,
	rows: readonly HoldRow[],
	ports: HoldPorts = PORTS,
): Promise<DuetHold> {
	try {
		return { ok: true, held: await readHeld(root, rows, ports) };
	} catch (err) {
		return { ok: false, error: caught(err).message };
	}
}
