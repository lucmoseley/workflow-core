import fs from "node:fs";
import path from "node:path";
import { dataOrThrow, readText } from "./file-read.js";
import { requiredGroup } from "./regex-group.mts";
import { byId, loadRegister } from "./rulings.mts";

// ruling:R8461-5
const AUDIT_SESSION_STOP = 100; // ruling:R8461-5
const LEDGER = "launches.jsonl";
const AGREED = /^(\d+)@(\S+)$/;

export interface Audit {
	dir: string;
	stop: number;
}

const ledgerOf = (dir: string) => path.join(dir, LEDGER);

const sessionsUsed = (dir: string) =>
	(dataOrThrow(readText(ledgerOf(dir))) ?? "")
		.split("\n")
		.filter((line) => line.trim()).length;

export function auditRefusal(
	{ dir, stop }: Audit,
	size: number,
): string | null {
	const used = sessionsUsed(dir);
	if (used + size <= stop) return null;
	return `the audit in ${dir} has launched ${used} of its ${stop} sessions, so ${size} more would pass its stop. Report on the runs there are; only the founder agrees more, in a ruling a new plan names with --agreed <sessions>@<ruling id>`;
}

export function recordLaunch(
	dir: string,
	launch: { id: string; root: string; at: string },
) {
	fs.mkdirSync(dir, { recursive: true });
	fs.appendFileSync(ledgerOf(dir), `${JSON.stringify(launch)}\n`);
}

export function readAuditStop(
	spec: string | null,
	root: string,
): number | string {
	if (spec === null) return AUDIT_SESSION_STOP;
	const m = AGREED.exec(spec);
	if (!m) return `--agreed takes <sessions>@<ruling id>, got ${spec}`;
	const sessions = requiredGroup(m, 1, AGREED);
	const id = requiredGroup(m, 2, AGREED);
	const ruling = byId(loadRegister(root), id);
	if (!ruling) return `--agreed names ${id}, which the rulings register lacks`;
	return new RegExp(`\\b${sessions}\\b`).test(ruling.statement)
		? Number(sessions)
		: `--agreed names ${id}, which does not say ${sessions}: ${ruling.statement}`;
}
