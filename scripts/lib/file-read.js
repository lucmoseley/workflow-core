const fs = require("node:fs");
const { caught } = require("./caught.js");

/**
 * @template T
 * @typedef {{ state: "absent" }
 *   | { state: "read", data: T }
 *   | { state: "unreadable", error: unknown, message: string }} FileRead
 */

/**
 * @template T
 * @param {() => T} read
 * @returns {FileRead<T>}
 */
function attempt(read) {
	try {
		return { state: "read", data: read() };
	} catch (error) {
		const { code, message } = caught(error);
		return code === "ENOENT" || code === "ENOTDIR"
			? { state: "absent" }
			: { state: "unreadable", error, message };
	}
}

/**
 * @param {string} file
 * @returns {FileRead<string>}
 */
const readText = (file) => attempt(() => fs.readFileSync(file, "utf8"));

/**
 * @param {string} file
 * @returns {FileRead<Buffer>}
 */
const readBytes = (file) => attempt(() => fs.readFileSync(file));

/**
 * @param {string} file
 * @returns {FileRead<unknown>}
 */
const readJson = (file) =>
	attempt(
		() => /** @type {unknown} */ (JSON.parse(fs.readFileSync(file, "utf8"))),
	);

/**
 * @param {string} file
 * @param {(size: number) => { from: number, length: number }} pick
 * @returns {{ text: string, from: number }}
 */
function readSlice(file, pick) {
	const fd = fs.openSync(file, "r");
	try {
		const { from, length } = pick(fs.fstatSync(fd).size);
		const buf = Buffer.alloc(length);
		const got = fs.readSync(fd, buf, 0, length, from);
		return { text: buf.toString("utf8", 0, got), from };
	} finally {
		fs.closeSync(fd);
	}
}

/**
 * @param {string} file
 * @param {number} bytes
 * @returns {FileRead<{ text: string, partial: boolean }>}
 */
const readTail = (file, bytes) =>
	attempt(() => {
		const { text, from } = readSlice(file, (size) => {
			const start = Math.max(0, size - bytes);
			return { from: start, length: size - start };
		});
		return { text, partial: from > 0 };
	});

/**
 * @param {string} file
 * @param {number} bytes
 * @returns {FileRead<string>}
 */
const readHead = (file, bytes) =>
	attempt(
		() =>
			readSlice(file, (size) => ({ from: 0, length: Math.min(size, bytes) }))
				.text,
	);

/**
 * @template T
 * @param {FileRead<T>} got
 * @returns {T | null}
 */
function dataOrThrow(got) {
	if (got.state === "unreadable") throw got.error;
	return got.state === "read" ? got.data : null;
}

/**
 * @template T
 * @param {FileRead<T>} got
 * @returns {T | null}
 */
const dataOrNull = (got) => (got.state === "read" ? got.data : null);

module.exports = {
	readBytes,
	readJson,
	readHead,
	readTail,
	readText,
	dataOrNull,
	dataOrThrow,
};
