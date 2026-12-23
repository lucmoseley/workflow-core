#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { caught } from "./lib/caught.js";
import { parseOrCode } from "./lib/cli-args.js";
import { quantile } from "./lib/gate-judge-score.js";
import { objectOrThrow, objectsOrThrow } from "./lib/json-shape.mts";
import { askMeaning, type Meaning } from "./lib/message-meaning.mts";
import { scriptPath } from "./lib/script-path.js";
import { writeFd } from "./lib/write-fd.js";

const USAGE = `usage: node ${scriptPath("measure-message-meaning.mts")} [--runs <n>]`;
const CASES = path.join(
	import.meta.dirname,
	"fixtures",
	"message-meaning-cases.json",
);

const out = (text: string) => writeFd(1, `${text}\n`);

function measureOne(text: string) {
	const startedAt = Date.now();
	const read = askMeaning(text);
	return { ms: Date.now() - startedAt, read };
}

function readCases() {
	const file: unknown = JSON.parse(fs.readFileSync(CASES, "utf8"));
	const { cases } = objectOrThrow(file, CASES);
	return objectsOrThrow(cases, `${CASES}: cases`, {
		id: "string",
		text: "string",
	}).map(({ id, text, want }) => ({
		id,
		text,
		want: objectOrThrow(want, `${CASES}: ${id}: want`),
	}));
}

function wrongFields(
	want: Record<string, unknown>,
	meaning: Meaning,
): string[] {
	const got: Record<string, unknown> = {
		secret: Boolean(meaning.secret),
		stepsElsewhere: Boolean(meaning.stepsElsewhere),
		approval: [...meaning.approval.keys()],
		whoActs: [...meaning.whoActs.keys()],
	};
	return Object.entries(want)
		.filter(
			([field, value]) => JSON.stringify(value) !== JSON.stringify(got[field]),
		)
		.map(([field]) => field);
}

function measure(runs: number) {
	const times: number[] = [];
	let wrong = 0;
	for (const { id, text, want } of readCases())
		for (let run = 1; run <= runs; run++) {
			const { ms, read } = measureOne(text);
			times.push(ms);
			const faults =
				read && "reading" in read
					? wrongFields(want, read.reading)
					: [`unread: ${read ? read.why : "its ending leaves nothing to ask"}`];
			if (faults.length === 0) continue;
			wrong++;
			out(`${id} run ${run}: ${faults.join(", ")}`);
		}
	times.sort((a, b) => a - b);
	const seconds = (q: number) => (quantile(times, q) / 1000).toFixed(1);
	out(
		`${wrong} of ${times.length} readings wrong; median ${seconds(0.5)} s, p90 ${seconds(0.9)} s, max ${seconds(1)} s`,
	);
	return wrong > 0 ? 1 : 0;
}

function main(): number {
	const parsed = parseOrCode(process.argv.slice(2), {
		usage: USAGE,
		flags: { "--runs": "value" },
	});
	if (typeof parsed === "number") return parsed;
	const runs = Number(parsed.flags["--runs"] ?? 1);
	if (!Number.isInteger(runs) || runs < 1) {
		writeFd(2, `--runs is a whole number, 1 or more.\n${USAGE}\n`);
		return 2;
	}
	try {
		return measure(runs);
	} catch (e) {
		writeFd(2, `${caught(e).message}\n`);
		return 1;
	}
}

process.exitCode = main();
