import fs from "node:fs";
import { caught } from "./caught.js";

// workflow-core#7438
export function trimLog(file: string, maxBytes: number, keepBytes: number) {
	let size: number;
	try {
		size = fs.statSync(file).size;
	} catch (err) {
		if (caught(err).code === "ENOENT") return;
		throw err;
	}
	if (size <= maxBytes) return;
	const fd = fs.openSync(file, "r+");
	try {
		const tail = Buffer.alloc(Math.min(keepBytes + 1, size));
		const read = fs.readSync(fd, tail, 0, tail.length, size - tail.length);
		const cut = tail.subarray(0, read).indexOf(0x0a);
		const kept = cut === -1 ? Buffer.alloc(0) : tail.subarray(cut + 1, read);
		fs.writeSync(fd, kept, 0, kept.length, 0);
		fs.ftruncateSync(fd, kept.length);
	} finally {
		fs.closeSync(fd);
	}
}
