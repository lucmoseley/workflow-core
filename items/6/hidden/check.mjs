import fs from "node:fs";
import { SET } from "/trial/shared/set.mjs";
import { EDITED } from "./cases.mjs";
import { chain } from "./grow.mjs";
import {
	inLanes,
	play,
	playUntilWrong,
	SHORTENING_MOST_MS,
	START,
	shorten,
	tellAll,
	WORK,
} from "./lanes.mjs";
import { ownModules, realChain } from "./real.mjs";

const REFERENCE = "/trial/reference/maps.json";
const CHAINS = 24; // guess, #8587
const CHAIN_LENGTH = 12; // guess, #8587
const REAL_CHAIN = new Array(8).fill(1); // guess, #8587
const MOST_SHORTENED = 2; // guess, #8587

const only = process.env.ONLY;
const isWanted = ({ name }) => !only || name.includes(only);
const chains = Array.from({ length: CHAINS }, (_, i) => chain(i, CHAIN_LENGTH));
const written = Object.entries(EDITED).map(([name, [repair, score]]) => ({
	name,
	...(SET === "repair" ? repair : score),
}));
const jobs = [...chains, ...written].filter(isWanted);

async function makeReference() {
	const maps = {};
	await inLanes(jobs, async (lane, job) => {
		maps[job.name] = (await play(lane, START, job, { isCold: true })).answers;
	});
	fs.writeFileSync(REFERENCE, JSON.stringify(maps));
	for (const { name } of jobs) {
		const runs = maps[name].filter((a) => a.map !== null);
		console.log(
			`${name}: exits ${runs.map((a) => a.exit).join(" ")}, ${new Set(runs.map((a) => a.map)).size} different maps of ${runs.length}`,
		);
	}
}

const wanted = process.argv.includes("--reference")
	? null
	: JSON.parse(fs.readFileSync(REFERENCE, "utf8"));

async function realFiles(lane) {
	const job = realChain(1, REAL_CHAIN, await ownModules(lane));
	const { answers } = await play(`${lane}-cold`, WORK, job, {
		isCold: true,
		isStartsCode: true,
	});
	return playUntilWrong(lane, WORK, job, answers);
}

const isWritten = ({ kase }) => written.some((job) => job.name === kase.name);
const lengthOf = ({ kase, at }) => at + (kase.keeps ? CHAIN_LENGTH : 0);

async function toBeTold(wrong) {
	if (SET === "score") return wrong;
	const untilMs = Date.now() + SHORTENING_MOST_MS;
	const chainsWrong = wrong
		.filter((w) => !isWritten(w))
		.sort((a, b) => lengthOf(a) - lengthOf(b));
	const short = [];
	for (const w of chainsWrong.slice(0, MOST_SHORTENED))
		if (short.length === 0 || Date.now() < untilMs)
			short.push(await shorten("/tmp/short", WORK, w, untilMs));
	return [...short, ...wrong.filter(isWritten)];
}

if (wanted) {
	const uses = [
		...[{ name: "the repository's own files", use: realFiles }].filter(
			isWanted,
		),
		...jobs.map((job) => ({
			use: (lane) => playUntilWrong(lane, WORK, job, wanted[job.name]),
		})),
	];
	const results = await inLanes(uses, (lane, { use }) => use(lane));
	const wrong = results.flatMap((r) => r.wrong ?? []);
	const failures = await toBeTold(wrong);
	console.log(
		JSON.stringify({
			pass: failures.length === 0,
			cases: results.reduce((n, r) => n + r.cases, 0),
			failures: tellAll(failures, wrong.length - failures.length),
		}),
	);
} else await makeReference();
