#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { caught } from "./lib/caught.js";
import { parseOrCode } from "./lib/cli-args.js";
import { quantile } from "./lib/gate-judge-score.js";
import { askMeaning, type Meaning } from "./lib/message-meaning.mts";
import { scriptPath } from "./lib/script-path.js";
import { writeFd } from "./lib/write-fd.js";

const USAGE = `usage: node ${scriptPath("measure-message-meaning.mts")} [--runs <n>]`;
const CASES = path.join(
	import.meta.dirname,
	"fixtures",
	"message-meaning-cases.json",
);

interface Want {
	secret?: boolean;
	stepsElsewhere?: boolean;
	approval?: string[];
	whoActs?: string[];
}
interface Case {
	id: string;
	text: string;
	want: Want;
}

const out = (text: string) => writeFd(1, `${text}\n`);

function measureOne(text: string) {
	const startedAt = Date.now();
	const read = askMeaning(text);
	return { ms: Date.now() - startedAt, read };
}

function wrongFields(want: Want, meaning: Meaning): string[] {
	const got = {
		secret: Boolean(meaning.secret),
		stepsElsewhere: Boolean(meaning.stepsElsewhere),
		approval: [...meaning.approval.keys()],
		whoActs: [...meaning.whoActs.keys()],
	};
	return Object.entries(want)
		.filter(
			([field, value]) =>
				JSON.stringify(value) !== JSON.stringify(got[field as keyof Meaning]),
		)
		.map(([field]) => field);
}

function measure(runs: number): number {
	const { cases }: { cases: Case[] } = JSON.parse(
		fs.readFileSync(CASES, "utf8"),
	);
	const times: number[] = [];
	let wrong = 0;
	for (const { id, text, want } of cases)
		for (let run = 1; run <= runs; run++) {
			const { ms, read } = measureOne(text);
			times.push(ms);
			const faults =
				"why" in read
					? [`unread: ${read.why}`]
					: wrongFields(want, read.reading);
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
