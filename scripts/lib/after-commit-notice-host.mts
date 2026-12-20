import fs from "node:fs";
import path from "node:path";
import { reapDead } from "./after-commit-ledger.mts";
import { NOTICE_DIR, type RedTry } from "./after-commit-notice.js";
import { writeFileAtomic } from "./atomic-write.js";
import { caught } from "./caught.js";
import type { HostEnv } from "./core-contract.js";
import { repoRoot } from "./git.js";
import { asObject } from "./json-shape.mts";
import { markersDir } from "./marker-root.js";
import { fromEnv } from "./session-id.js";

const PREFIX = ".typecheck-red-";
// #3824 guess
const OUTPUT_CAP = 2000;
// guess, #6226
const NOTICE_CAP = 8000;
// guess, #6219
const SORTABLE_STAMP_DIGITS = 15;

const recordPathAt = (canonical: string, sid: string): string =>
	path.join(markersDir(canonical), `${PREFIX}${sid}`);

function recordPath(root: string, sid: string): string | null {
	const canonical = repoRoot(root);
	return canonical ? recordPathAt(canonical, sid) : null;
}

export const TYPECHECK_ROW = "typecheck";
// guess, #6270: past the after-commit run's 48 s median (#6226), under the Stop hook's registered 75 s timeout
export const TYPECHECK_WAIT_MS = 60_000;

export function recordRed(
	root: string,
	sid: string,
	{ command, output }: { command: string; output: string },
): void {
	const file = recordPath(root, sid);
	if (!file) throw new Error("git names no canonical checkout");
	writeFileAtomic(
		file,
		JSON.stringify({
			at: new Date().toISOString(),
			command,
			output: output.slice(0, OUTPUT_CAP),
			cut: output.length > OUTPUT_CAP,
		}),
	);
}

const noticeDirOf = (canonical: string): string =>
	path.join(markersDir(canonical), NOTICE_DIR);

function noticeDir(root: string): string | null {
	const canonical = repoRoot(root);
	return canonical ? noticeDirOf(canonical) : null;
}

let written = 0;

const buildNoticeName = (sid: string, at: string, n: number): string =>
	`${sid}.${at}-${process.pid}-${n}`;

const isNotice = (name: string, sid: string): boolean =>
	name.startsWith(`${sid}.`) &&
	/^\d+-\d+-\d+$/.test(name.slice(sid.length + 1));

function recordNotice(root: string, sid: string, text: string): void {
	const dir = noticeDir(root);
	if (!dir) throw new Error("git names no canonical checkout");
	const at = String(Date.now()).padStart(SORTABLE_STAMP_DIGITS, "0");
	written += 1;
	writeFileAtomic(
		path.join(dir, buildNoticeName(sid, at, written)),
		text.length > NOTICE_CAP
			? `${text.slice(0, NOTICE_CAP)}\n… cut here at ${NOTICE_CAP} characters.`
			: text,
		{ mkdir: true },
	);
}

export function recordOrReturn(
	cwd: string,
	env: NodeJS.ProcessEnv,
	text: string,
): string {
	const sid = fromEnv(env);
	if (!sid) return text;
	recordNotice(cwd, sid, text);
	return "";
}

function takeNotices(
	canonical: string,
	sid: string,
	log: (what: string) => void,
): string[] {
	const dir = noticeDirOf(canonical);
	let names: string[];
	try {
		names = fs.readdirSync(dir);
	} catch (e) {
		if (caught(e).code !== "ENOENT")
			log(`the after-commit notices went unread: ${caught(e).message}`);
		return [];
	}
	const notices: string[] = [];
	for (const name of names.filter((n) => isNotice(n, sid)).sort()) {
		const file = path.join(dir, name);
		const taken = `${file}.taken-${process.pid}`;
		try {
			fs.renameSync(file, taken);
			notices.push(fs.readFileSync(taken, "utf8"));
		} catch (e) {
			if (caught(e).code !== "ENOENT")
				log(`an after-commit notice went unread: ${caught(e).message}`);
		} finally {
			fs.rmSync(taken, { force: true });
		}
	}
	return notices;
}

function isRedTry(value: unknown): value is RedTry {
	const red = asObject(value);
	return (
		typeof red?.at === "string" &&
		typeof red.command === "string" &&
		typeof red.output === "string" &&
		typeof red.cut === "boolean"
	);
}

export function takeRed(
	root: string,
	sid: string,
	log: (what: string) => void,
): RedTry | null {
	const canonical = repoRoot(root);
	return canonical ? takeRedAt(canonical, sid, log) : null;
}

function takeRedAt(
	canonical: string,
	sid: string,
	log: (what: string) => void,
): RedTry | null {
	const file = recordPathAt(canonical, sid);
	const taken = `${file}.${process.pid}`;
	try {
		fs.renameSync(file, taken);
		const red: unknown = JSON.parse(fs.readFileSync(taken, "utf8"));
		if (!isRedTry(red)) throw new Error(`${taken} is not a RED record`);
		return red;
	} catch (e) {
		if (caught(e).code !== "ENOENT")
			log(`a RED record went unread: ${caught(e).message}`);
		return null;
	} finally {
		fs.rmSync(taken, { force: true });
	}
}

export function buildHostPorts({ root, log }: HostEnv) {
	let found: { canonical: string | null } | undefined;
	const canonicalOnce = () => {
		found ??= { canonical: repoRoot(root) };
		return found.canonical;
	};
	return {
		takeRed: (sid: string) => {
			const canonical = canonicalOnce();
			return canonical ? takeRedAt(canonical, sid, log) : null;
		},
		takeNotices: (sid: string) => {
			const canonical = canonicalOnce();
			return canonical
				? [
						...reapDead(canonical, sid, log),
						...takeNotices(canonical, sid, log),
					]
				: [];
		},
	};
}
