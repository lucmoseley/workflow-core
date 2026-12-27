#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { describeAge } from "./lib/age-text.js";
import type { CheckSpec } from "./lib/check.js";
import { runCheck } from "./lib/check.js";
import { commonDirOrSkip } from "./lib/common-dir-check.mts";
import { readText } from "./lib/file-read.js";
import { shellQuote } from "./lib/sh-quote.mts";

const LOG_NAME = "gc.log";
const LOOSE_OBJECTS = /unreachable loose objects/;

function readStandingLog(log: string, text: string) {
	const stat = fs.statSync(log, { throwIfNoEntry: false });
	return stat === undefined
		? null
		: { text: text.trim(), ms: Date.now() - stat.mtimeMs };
}

export const SPEC: CheckSpec = {
	name: "gc-log",
	usage: "node check-gc-log.mts [--json]",
	run(ctx) {
		const common = commonDirOrSkip(ctx, LOG_NAME);
		const log = path.join(common, LOG_NAME);
		const read = readText(log);
		if (read.state === "unreadable") ctx.broken(`${log}: ${read.message}`);
		const found =
			read.state === "read" ? readStandingLog(log, read.data) : null;
		if (found !== null) {
			const age = describeAge(found.ms);
			const git = `git -C ${shellQuote(common)}`;
			ctx.warn(
				"STANDING-GC-LOG",
				`${log} is ${age} old`,
				{ path: log, ageMs: Math.round(found.ms), text: found.text },
				LOG_NAME,
			);
			ctx.say(
				`STANDING-GC-LOG — ${log} (${age} old) reads:\n` +
					found.text
						.split("\n")
						.map((l) => `    ${l}\n`)
						.join("") +
					"  git's automatic gc skips while this log is younger than gc.logExpiry (default 1 day), and each later run rewrites it while the cause stands.\n" +
					`  Clear it: \`${git} gc\`.\n` +
					(LOOSE_OBJECTS.test(found.text)
						? "  .husky/pre-auto-gc packs these objects before auto gc meets them (workflow-core#7267), so this log means that hook was skipped or its pack failed: check that `git config core.hooksPath` names a .husky/_ holding pre-auto-gc and that HUSKY is not 0.\n"
						: "") +
					"  Nothing was run; this check only reports.\n",
			);
		}
		return {
			okLine: `no gc.log stands in ${common}.`,
			noun: "standing gc.log",
			count: found === null ? 0 : 1,
			data: { common, standing: found !== null },
		};
	},
};

if (import.meta.main) runCheck(SPEC);
