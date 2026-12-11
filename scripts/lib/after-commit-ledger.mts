import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pidAlive, readProcStartOf } from "./arbiter-proc.js";
import { createFileExclusive, sweepDeadAsides } from "./atomic-write.js";
import { caught, ignoreFailure } from "./caught.js";
import { readText } from "./file-read.js";
import { SHORT_SHA } from "./git.js";
import {
	AFTER_COMMIT_LEDGER_DIR,
	AFTER_COMMIT_LOG_DIR,
	markersDir,
} from "./marker-root.js";
import { repoRoot } from "./test-pass-marker.js";

// guess, workflow-core#6271: the hook, or else the run as its first act, appends the pid within a second of the ledger's write
const START_GRACE_MS = 60_000;
const UNSESSIONED = "_";
const TAKEN = ".taken-";
// guess, workflow-core#6290: a load failure's headline and first frames, not its whole stack
const QUOTED_LINES = 20;
// guess, workflow-core#6290: a source line Node echoes from a minified module stays one line
const QUOTED_LINE_CHARS = 200;
const TAG = {
	commit: "commit ",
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
	pid: number | null;
	start: string | null;
	armed: string[];
	claimed: boolean;
	reported: boolean;
	ran: Set<string>;
}

const ledgersIn = (markers: string): string =>
	path.join(markers, AFTER_COMMIT_LEDGER_DIR);

const logsIn = (markers: string): string =>
	path.join(markers, AFTER_COMMIT_LOG_DIR);

const ledgerDir = (canonical: string): string =>
	ledgersIn(markersDir(canonical));

export const logOf = (ledger: string): string =>
	path.join(logsIn(path.dirname(path.dirname(ledger))), path.basename(ledger));

const ownedBy = (name: string, owner: string): boolean =>
	name.startsWith(`${owner}.`);

function dropOrphanLogs(markers: string, owner: string): void {
	const ledgers = ledgersIn(markers);
	const logs = logsIn(markers);
	for (const name of fs.readdirSync(logs)) {
		if (ownedBy(name, owner) && !fs.existsSync(path.join(ledgers, name)))
			ignoreFailure(() => fs.rmSync(path.join(logs, name), { force: true }));
	}
}

export function openLedger(
	cwd: string,
	sid: string | null,
	{ commit, armed }: { commit: string; armed: string[] },
): string {
	const canonical = repoRoot(cwd);
	if (!canonical) throw new Error("git names no canonical checkout");
	const markers = markersDir(canonical);
	const dir = ledgersIn(markers);
	fs.mkdirSync(dir, { recursive: true });
	fs.mkdirSync(logsIn(markers), { recursive: true });
	const owner = sid ?? UNSESSIONED;
	dropOrphanLogs(markers, owner);
	sweepDeadAsides(dir, pidAlive);
	const file = path.join(dir, `${owner}.${randomUUID()}`);
	createFileExclusive(
		file,
		[`${TAG.commit}${commit}`, ...armed.map((id) => `${TAG.armed}${id}`)]
			.map((l) => `${l}\n`)
			.join(""),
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

interface Taken {
	ledger: Ledger;
	log: ReturnType<typeof readText>;
}

function take(file: string): Taken | null {
	const taken = `${file}${TAKEN}${process.pid}`;
	const log = readText(logOf(file));
	try {
		fs.renameSync(file, taken);
		return { ledger: parseLedger(fs.readFileSync(taken, "utf8")), log };
	} catch (e) {
		if (caught(e).code === "ENOENT") return null;
		throw e;
	} finally {
		fs.rmSync(taken, { force: true });
	}
}

const KILLED =
	"it ended before it finished, killed from outside or stopped with the machine";

function quoted(output: string): string {
	const lines = output.split("\n");
	const shown = lines
		.slice(0, QUOTED_LINES)
		.map((l) =>
			l.length > QUOTED_LINE_CHARS ? `${l.slice(0, QUOTED_LINE_CHARS)}…` : l,
		);
	if (lines.length > QUOTED_LINES) shown.push("…");
	return `\nIts output:\n${shown.map((l) => `    ${l}`).join("\n")}`;
}

function deathNotice(
	{ ledger, log }: Taken,
	why: string | undefined,
): string | null {
	if (ledger.reported) return null;
	const unrun = unrunOf(ledger.armed, ledger.ran);
	if (why || ledger.claimed)
		return didNotRun(ledger.commit, unrun, why ?? KILLED);
	if (log.state === "unreadable")
		return didNotRun(
			ledger.commit,
			unrun,
			`it died before it began, and its log could not be read: ${log.message}`,
		);
	const notice = didNotRun(ledger.commit, unrun, "it died before it began");
	const output = log.state === "read" ? log.data.trim() : "";
	return output ? `${notice}${quoted(output)}` : notice;
}

interface Leftover {
	sid: string | null;
	text: string;
}

export function takeLeftover(
	file: string,
	why: string | undefined,
): Leftover | null {
	const taken = take(file);
	const text = taken && deathNotice(taken, why);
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
	ownedBy(path.basename(file), sid);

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
