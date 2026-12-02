import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pidAlive, readProcStartOf } from "./arbiter-proc.js";
import { caught, ignoreFailure } from "./caught.js";
import { readText } from "./file-read.js";
import { SHORT_SHA } from "./git.js";
import { AFTER_COMMIT_LEDGER_DIR, markersDir } from "./marker-root.js";
import { repoRoot } from "./test-pass-marker.js";

// guess, #6271: the hook, or else the run as its first act, appends the pid within a second of the ledger's write
const START_GRACE_MS = 60_000;
const UNSESSIONED = "_";
const TAKEN = ".taken-";
const TAG = {
	commit: "commit ",
	log: "log ",
	pid: "pid ",
	start: "start ",
	armed: "armed ",
	claimed: "claimed",
	reported: "reported",
	ran: "ran ",
} as const;

export const short = (sha: string): string => sha.slice(0, SHORT_SHA);

export const didNotRun = (
	commit: string,
	unrun: string[],
	why: string,
): string =>
	`The after-commit run for ${short(commit)} did not finish, so its silence is no clean result: ${unrun.length > 0 ? unrun.join(", ") : "its unfinished steps"} did not run — ${why}.`;

export const unrunOf = (armed: string[], finished: Set<string>): string[] =>
	armed.filter((id) => !finished.has(id));

interface Ledger {
	commit: string;
	log: string | null;
	pid: number | null;
	start: string | null;
	armed: string[];
	claimed: boolean;
	reported: boolean;
	ran: Set<string>;
}

const ledgerDir = (canonical: string): string =>
	path.join(markersDir(canonical), AFTER_COMMIT_LEDGER_DIR);

export function openLedger(
	cwd: string,
	sid: string | null,
	{
		commit,
		armed,
		log,
	}: { commit: string; armed: string[]; log: string | null },
): string {
	const canonical = repoRoot(cwd);
	if (!canonical) throw new Error("git names no canonical checkout");
	const dir = ledgerDir(canonical);
	fs.mkdirSync(dir, { recursive: true });
	const file = path.join(dir, `${sid ?? UNSESSIONED}.${randomUUID()}`);
	fs.writeFileSync(
		file,
		[
			`${TAG.commit}${commit}`,
			...(log ? [`${TAG.log}${log}`] : []),
			...armed.map((id) => `${TAG.armed}${id}`),
		]
			.map((l) => `${l}\n`)
			.join(""),
		{ flag: "wx" },
	);
	return file;
}

function appendExisting(file: string, line: string): void {
	let fd: number;
	try {
		fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_APPEND);
	} catch (e) {
		if (caught(e).code === "ENOENT") return;
		throw e;
	}
	try {
		fs.writeSync(fd, `${line}\n`);
	} finally {
		fs.closeSync(fd);
	}
}

export function notePid(file: string, pid: number): void {
	const start = readProcStartOf(pid);
	appendExisting(
		file,
		start ? `${TAG.pid}${pid}\n${TAG.start}${start}` : `${TAG.pid}${pid}`,
	);
}

export const noteClaimed = (file: string): void =>
	appendExisting(file, TAG.claimed);

export const noteReported = (file: string): void =>
	appendExisting(file, TAG.reported);

export const noteRan = (file: string, id: string): void =>
	appendExisting(file, `${TAG.ran}${id}`);

export function noted(
	log: (what: string) => void,
	what: string,
	act: () => void,
): void {
	try {
		act();
	} catch (e) {
		log(`the ledger's ${what} went unwritten: ${caught(e).message}`);
	}
}

export const dropLedger = (file: string): void =>
	ignoreFailure(() => fs.rmSync(file, { force: true }));

function parseLedger(text: string): Ledger {
	const lines = text.split("\n");
	const values = (tag: string): string[] =>
		lines.filter((l) => l.startsWith(tag)).map((l) => l.slice(tag.length));
	return {
		commit: values(TAG.commit)[0] ?? "",
		log: values(TAG.log)[0] ?? null,
		pid: Number(values(TAG.pid)[0]) || null,
		start: values(TAG.start)[0] ?? null,
		armed: values(TAG.armed),
		claimed: lines.includes(TAG.claimed),
		reported: lines.includes(TAG.reported),
		ran: new Set(values(TAG.ran)),
	};
}

export const readArmed = (file: string): string[] =>
	parseLedger(fs.readFileSync(file, "utf8")).armed;

const sessionOf = (file: string): string | null => {
	const sid = path.basename(file).split(".")[0] ?? "";
	return sid && sid !== UNSESSIONED ? sid : null;
};

function stillRunning({ pid, start }: Ledger): boolean {
	if (pid === null) return false;
	return start ? readProcStartOf(pid) === start : pidAlive(pid);
}

function take(file: string): Ledger | null {
	const taken = `${file}${TAKEN}${process.pid}`;
	try {
		fs.renameSync(file, taken);
		return parseLedger(fs.readFileSync(taken, "utf8"));
	} catch (e) {
		if (caught(e).code === "ENOENT") return null;
		throw e;
	} finally {
		fs.rmSync(taken, { force: true });
	}
}

const KILLED =
	"it ended before it finished, killed from outside or stopped with the machine";

function deathNotice(ledger: Ledger, why: string | undefined): string | null {
	if (ledger.reported) return null;
	const unrun = unrunOf(ledger.armed, ledger.ran);
	let reason = why ?? KILLED;
	if (!why && !ledger.claimed)
		reason = `it died before it began${ledger.log ? `; ${ledger.log} says why` : ""}`;
	return didNotRun(ledger.commit, unrun, reason);
}

interface Leftover {
	sid: string | null;
	text: string;
}

export function takeLeftover(
	file: string,
	why: string | undefined,
): Leftover | null {
	const ledger = take(file);
	const text = ledger && deathNotice(ledger, why);
	return text ? { sid: sessionOf(file), text } : null;
}

function ended(file: string): boolean {
	const ledger = parseLedger(fs.readFileSync(file, "utf8"));
	if (ledger.pid !== null) return !stillRunning(ledger);
	return Date.now() - fs.statSync(file).mtimeMs > START_GRACE_MS;
}

function reapOne(file: string, log: (what: string) => void): string | null {
	try {
		return ended(file) ? (takeLeftover(file, undefined)?.text ?? null) : null;
	} catch (e) {
		if (caught(e).code !== "ENOENT")
			log(`an after-commit run ledger went unread: ${caught(e).message}`);
		return null;
	}
}

function readLedgerFiles(
	canonical: string,
	log: (what: string) => void,
): string[] {
	const dir = ledgerDir(canonical);
	try {
		return fs
			.readdirSync(dir)
			.filter((name) => !name.includes(TAKEN))
			.map((name) => path.join(dir, name));
	} catch (e) {
		if (caught(e).code !== "ENOENT")
			log(`the after-commit run ledgers went unread: ${caught(e).message}`);
		return [];
	}
}

const belongsTo = (file: string, sid: string): boolean =>
	path.basename(file).startsWith(`${sid}.`);

export function reapDead(
	canonical: string,
	sid: string,
	log: (what: string) => void,
): string[] {
	const notices: string[] = [];
	for (const file of readLedgerFiles(canonical, log)) {
		if (belongsTo(file, sid)) {
			const notice = reapOne(file, log);
			if (notice) notices.push(notice);
		} else if (belongsTo(file, UNSESSIONED)) reapOne(file, log);
	}
	return notices;
}

export interface LiveRun {
	pid: number;
	commit: string;
}

export function readOwnUnfinished(
	canonical: string,
	sid: string,
	row: string,
	log: (what: string) => void,
): LiveRun[] {
	return readLedgerFiles(canonical, log)
		.filter((file) => belongsTo(file, sid))
		.flatMap((file) => {
			const read = readText(file);
			if (read.state === "unreadable")
				log(`an after-commit run ledger went unread: ${read.message}`);
			if (read.state !== "read") return [];
			const ledger = parseLedger(read.data);
			if (!ledger.pid || !ledger.armed.includes(row) || ledger.ran.has(row))
				return [];
			return stillRunning(ledger)
				? [{ pid: ledger.pid, commit: ledger.commit }]
				: [];
		});
}
