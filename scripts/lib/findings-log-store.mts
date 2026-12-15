import fs from "node:fs";
import path from "node:path";
import { stateDir } from "./arbiter-core.js";
import { withDirLock } from "./dir-lock.js";
import { readText } from "./file-read.js";
import {
	inWindow,
	KEY_ONS,
	type LogEvent,
	PROMOTION_KINDS,
	type Store,
} from "./findings-log.mts";
import { parseJsonl } from "./jsonl.js";

const TYPES = new Set([
	"sighting",
	"adopted",
	"promoted",
	"promoting",
	"abandoned",
	"closed",
	"digested",
]);

const SIGHTING_FIELDS = ["fingerprint", "subsystem", "title", "body"];

const hasEventFields = (row: Record<string, unknown>) =>
	(row.type !== "sighting" && row.type !== "adopted") ||
	SIGHTING_FIELDS.every((f) => typeof row[f] === "string");

const hasTicket = (row: Record<string, unknown>) =>
	(row.type !== "promoted" && row.type !== "closed") ||
	typeof row.ticket === "number";

const isEvent = (
	row: Record<string, unknown>,
): row is LogEvent & Record<string, unknown> =>
	TYPES.has(String(row.type)) &&
	typeof row.time === "string" &&
	!Number.isNaN(Date.parse(row.time)) &&
	hasEventFields(row) &&
	hasTicket(row) &&
	(row.type !== "promoted" ||
		(PROMOTION_KINDS as readonly unknown[]).includes(row.kind)) &&
	((row.type !== "closed" && row.type !== "promoting") ||
		(KEY_ONS as readonly unknown[]).includes(row.on));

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

export const findingsLogFile = (repo: string) =>
	path.join(stateDir(), "findings-log", `${repo.replace("/", "__")}.jsonl`);

export const hostFindingsStore = (repo: string) =>
	findingsStoreAt(findingsLogFile(repo));
