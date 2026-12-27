import fs from "node:fs";
import path from "node:path";
import { readText } from "./file-read.js";
import { procRoot } from "./proc-root.mts";

// https://man7.org/linux/man-pages/man2/open.2.html
const ACCESS_MODE = 3;

function readNames(dir: string): string[] | null {
	try {
		return fs.readdirSync(dir);
	} catch {
		return null;
	}
}

function readTarget(link: string): string | null {
	try {
		return fs.readlinkSync(link);
	} catch {
		return null;
	}
}

function isOpenForWriting(info: string): boolean {
	const got = readText(info);
	const flags =
		got.state === "read" ? /^flags:\s*([0-7]+)$/m.exec(got.data)?.[1] : null;
	return flags ? (Number.parseInt(flags, 8) & ACCESS_MODE) !== 0 : false;
}

export function readWriters(file: string, proc = procRoot()): number[] | null {
	const pids = readNames(proc)?.filter((name) => /^\d+$/.test(name));
	if (!pids?.length) return null;
	return pids
		.filter((pid) =>
			(readNames(path.join(proc, pid, "fd")) ?? []).some(
				(fd) =>
					readTarget(path.join(proc, pid, "fd", fd)) === file &&
					isOpenForWriting(path.join(proc, pid, "fdinfo", fd)),
			),
		)
		.map(Number);
}
