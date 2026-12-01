#!/usr/bin/env node

const fs = require("node:fs");
const path = require("node:path");
const { caught } = require("./lib/caught.js");
const { runCheck } = require("./lib/check");
const { ghJson, parseErrLine } = require("./lib/gh");
const { asObject, objectsOrThrow } = require("./lib/json-shape.js");
const { procRoot } = require("./lib/proc-root.js");
const { RELEASE_READS, judgeCurrency } = require("./lib/wsl-currency.js");
const {
	WSL_BUDGET_MS,
	WSL_EXE,
	readInstalled,
} = require("./lib/wsl-version.js");

// workflow-core#4082 guess
const GH_BUDGET_MS = 80_000;

function readKernelRelease() {
	try {
		return fs.readFileSync(
			path.join(procRoot(), "sys/kernel/osrelease"),
			"utf8",
		);
	} catch (e) {
		const { code, message } = caught(e);
		return code === "ENOENT" ? "" : { why: message };
	}
}

/**
 * @template T
 * @param {string[]} args
 * @param {(raw: unknown) => T} parse
 * @returns {T | {why: string}}
 */
function readRelease(args, parse) {
	try {
		return parse(ghJson(args, { timeout: GH_BUDGET_MS }));
	} catch (e) {
		return { why: parseErrLine(e) };
	}
}

/**
 * @param {unknown} raw
 * @returns {import("./lib/wsl-currency.js").ReleaseRow[]}
 */
const parseReleaseRows = (raw) =>
	objectsOrThrow(raw, "WSL's releases").map(
		({ tag_name, prerelease, draft }, i) => {
			if (typeof tag_name !== "string")
				throw new Error(`WSL's releases: row ${i} has no tag_name`);
			return {
				tag_name,
				prerelease: prerelease === true,
				draft: draft === true,
			};
		},
	);

runCheck({
	name: "wsl-currency",
	usage: "node check-wsl-currency.js [--json]",
	run(ctx) {
		const { state, lines } = judgeCurrency({
			readKernelRelease,
			readInstalled: () =>
				readInstalled(process.env.WFC_WSL_EXE || WSL_EXE, WSL_BUDGET_MS),
			readLatest: () =>
				readRelease(RELEASE_READS.latest, (raw) => ({
					tag_name: asObject(raw)?.tag_name,
				})),
			readReleases: () => readRelease(RELEASE_READS.releases, parseReleaseRows),
		});
		if (state === "NOT_WSL") ctx.skip(lines.join(" "));
		if (state === "CURRENT")
			return { okLine: lines.join(" "), data: { state, lines } };
		ctx.warn(state === "BEHIND" ? "WSL-BEHIND" : "WSL-UNREAD", lines.join(" "));
		for (const line of lines) ctx.say(line);
		return { noun: "WSL currency finding(s)", data: { state, lines } };
	},
});
