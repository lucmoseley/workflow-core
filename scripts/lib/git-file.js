const fs = require("node:fs");
const path = require("node:path");

const { caught } = require("./caught.js");
const { dataOrNull, readText } = require("./file-read.js");

const ABSENT_CODES = new Set(["ENOENT", "ENOTDIR", "EISDIR"]);

/** @param {import("./file-read.js").FileRead<string>} got */
const isDirRead = (got) =>
	got.state === "unreadable" && caught(got.error).code === "EISDIR";

/** @param {string} file */
function readTextOrNull(file) {
	const got = readText(file);
	if (got.state === "unreadable" && !isDirRead(got)) throw got.error;
	return dataOrNull(got);
}

/**
 * @param {string} dir
 * @param {string} text
 */
function parseGitFileTarget(dir, text) {
	const gitDir = /^gitdir: (.+)$/m.exec(text)?.[1]?.trim();
	return gitDir ? path.resolve(dir, gitDir) : null;
}

/** @param {string} registration */
function readRegistrationCommonDir(registration) {
	const common = readTextOrNull(path.join(registration, "commondir"));
	if (common !== null) return path.resolve(registration, common.trim());
	return path.basename(path.dirname(registration)) === "worktrees"
		? path.dirname(path.dirname(registration))
		: null;
}

/**
 * @param {string} gitDir
 * @returns {string}
 */
function readGitDirCommonDir(gitDir) {
	const common = readTextOrNull(path.join(gitDir, "commondir"));
	return common === null ? gitDir : path.resolve(gitDir, common.trim());
}

/** @param {string} dir */
const isGitDir = (dir) =>
	["HEAD", "objects", "refs"].every((entry) =>
		fs.existsSync(path.join(dir, entry)),
	);

/**
 * @param {string} start
 * @returns {{top: string, gitDir: string | null} | null}
 */
function findDotGit(start) {
	for (let dir = start; ; dir = path.dirname(dir)) {
		const found = readDotGitAt(dir);
		if (found !== undefined) return found;
		if (path.dirname(dir) === dir) return null;
	}
}

/**
 * @param {string} dir
 * @returns {{top: string, gitDir: string | null} | undefined}
 */
function readDotGitAt(dir) {
	const dotGit = path.join(dir, ".git");
	const got = readText(dotGit);
	if (got.state === "read")
		return { top: dir, gitDir: parseGitFileTarget(dir, got.data) };
	if (got.state === "unreadable") {
		if (isDirRead(got)) return { top: dir, gitDir: dotGit };
		throw got.error;
	}
	return isGitDir(dir) ? { top: dir, gitDir: dir } : undefined;
}

/**
 * @param {string} start
 * @returns {{top: string, common: string | null} | null}
 */
function readRepoCommonDir(start) {
	const found = findDotGit(start);
	return (
		found && {
			top: found.top,
			common: found.gitDir && readGitDirCommonDir(found.gitDir),
		}
	);
}

/**
 * @param {string} start
 * @returns {string | null}
 */
const readWorkTreeGitDir = (start) => findDotGit(start)?.gitDir ?? null;

/** @param {string} root */
function readGitFileCommonDir(root) {
	const text = readTextOrNull(path.join(root, ".git"));
	const registration = text === null ? null : parseGitFileTarget(root, text);
	return registration && readRegistrationCommonDir(registration);
}

/**
 * @param {string} common
 * @returns {string[]}
 */
function readRegistrations(common) {
	const base = path.join(common, "worktrees");
	try {
		return fs.readdirSync(base).map((name) => path.join(base, name));
	} catch (err) {
		if (ABSENT_CODES.has(caught(err).code ?? "")) return [];
		throw err;
	}
}

/** @param {string} registration */
function readRegisteredTree(registration) {
	const gitFile = readTextOrNull(path.join(registration, "gitdir"))?.trim();
	return gitFile ? path.dirname(path.resolve(registration, gitFile)) : null;
}

/**
 * @param {string} start
 * @returns {{dir: string, text: string}|null}
 */
function readGitFile(start) {
	for (let dir = start; ; dir = path.dirname(dir)) {
		const got = readText(path.join(dir, ".git"));
		if (got.state === "read") return { dir, text: got.data };
		if (got.state === "unreadable") {
			if (isDirRead(got)) return null;
			throw got.error;
		}
		if (path.dirname(dir) === dir) return null;
	}
}

/** @param {string} file */
function realPathOrNull(file) {
	try {
		return fs.realpathSync(file);
	} catch {
		return null;
	}
}

/** @param {string} dir */
function readRegistrationFault(dir) {
	const dotGit = path.join(dir, ".git");
	const file = readText(dotGit);
	if (file.state === "absent") return null;
	if (file.state === "unreadable")
		return caught(file.error).code === "EISDIR"
			? null
			: `${dotGit} will not read: ${file.message}`;
	const registration = parseGitFileTarget(dir, file.data);
	if (registration === null) return `${dotGit} names no registration`;
	const back = readText(path.join(registration, "gitdir"));
	if (back.state === "unreadable")
		return `its registration ${registration} will not read: ${back.message}`;
	const gitFile = back.state === "read" ? back.data.trim() : "";
	if (!gitFile) return `its registration ${registration} is gone`;
	const tree = path.dirname(path.resolve(registration, gitFile));
	return realPathOrNull(path.join(tree, ".git")) === realPathOrNull(dotGit)
		? null
		: `its registration ${registration} names ${tree}`;
}

/**
 * @param {string} dir
 * @param {(fault: string) => void} say
 * @returns {() => boolean}
 */
function registrationGate(dir, say) {
	/** @type {string|null} */
	let said = null;
	return () => {
		const fault = readRegistrationFault(dir);
		if (fault !== null && fault !== said) say(fault);
		said = fault;
		return fault === null;
	};
}

module.exports = {
	parseGitFileTarget,
	readGitDirCommonDir,
	readRepoCommonDir,
	readGitFile,
	readGitFileCommonDir,
	readWorkTreeGitDir,
	readRegisteredTree,
	readRegistrationCommonDir,
	readRegistrationFault,
	readRegistrations,
	registrationGate,
};
