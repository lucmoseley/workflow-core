import fs from "node:fs";
import path from "node:path";
import { stateDirOf } from "./arbiter-core.js";
import { withDirLock } from "./dir-lock.js";
import { readText } from "./file-read.js";
import {
	inWindow,
	KEY_ONS,
	type LogEvent,
	PROMOTION_KINDS,
	type Store,
} from "./findings-log.mts";
import { hasFields, isStrings } from "./json-shape.mts";
import { parseJsonl } from "./jsonl.js";

const SIGHTED = {
	fingerprint: "string",
	subsystem: "string",
	title: "string",
	body: "string",
} as const;

const EVENT_FIELDS: Record<string, Record<string, "string" | "number">> = {
	sighting: SIGHTED,
	adopted: SIGHTED,
	promoted: { ticket: "number" },
	promoting: { token: "string" },
	abandoned: { token: "string" },
	closed: { ticket: "number" },
	digested: {},
};

const KEY_FIELDS = {
	fingerprint: { fingerprint: "string" },
	subsystem: { subsystem: "string" },
} as const;

const PROMOTION_FIELDS = {
	instance: { fingerprint: "string" },
	regression: { fingerprint: "string", regressionOf: "number" },
	cluster: { subsystem: "string" },
} as const;

const isOneOf = <T extends string>(v: unknown, all: readonly T[]): v is T =>
	(all as readonly unknown[]).includes(v);

const hasKey = (row: Record<string, unknown>) =>
	(row.type !== "closed" && row.type !== "promoting") ||
	(isOneOf(row.on, KEY_ONS) && hasFields(row, KEY_FIELDS[row.on]));

const hasPromotion = (row: Record<string, unknown>) =>
	row.type !== "promoted" ||
	(isOneOf(row.kind, PROMOTION_KINDS) &&
		hasFields(row, PROMOTION_FIELDS[row.kind]) &&
		(row.kind !== "cluster" || isStrings(row.fingerprints)));

const isEvent = (
	row: Record<string, unknown>,
): row is LogEvent & Record<string, unknown> => {
	const fields = Object.hasOwn(EVENT_FIELDS, String(row.type))
		? EVENT_FIELDS[String(row.type)]
		: null;
	return (
		fields !== null &&
		hasFields(row, { time: "string", ...fields }) &&
		!Number.isNaN(Date.parse(row.time)) &&
		hasKey(row) &&
		hasPromotion(row)
	);
};

function readAll(file: string): LogEvent[] {
	const read = readText(file);
	if (read.state === "unreadable") throw read.error;
	const text = read.state === "read" ? read.data : "";
	return parseJsonl(text).rows.filter(isEvent);
}

export function findingsStoreAt(file: string): Store {
	const read = (now: number) => readAll(file).filter((e) => inWindow(e, now));
	return {
		read,
		transact(now, fn) {
			fs.mkdirSync(path.dirname(file), { recursive: true });
			return withDirLock(`${file}.lock`, (held: boolean) =>
				fn(
					read(now),
					(e) => fs.appendFileSync(file, `${JSON.stringify(e)}\n`),
					held,
				),
			);
		},
	};
}

export const findingsLogFile = (repo: string, root?: string) =>
	path.join(
		stateDirOf(root),
		"findings-log",
		`${repo.replace("/", "__")}.jsonl`,
	);

export const hostFindingsStore = (repo: string, root?: string) =>
	findingsStoreAt(findingsLogFile(repo, root));
