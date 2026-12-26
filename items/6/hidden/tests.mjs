import { createHash } from "node:crypto";
import fs from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { SET } from "/trial/shared/set.mjs";
import {
	ADDED,
	CACHE_EDITED,
	MAP_EDITED,
	OWN_CODE,
	REMOVED,
} from "./cases.mjs";
import {
	everyFile,
	firstWrong,
	forget,
	GENERATOR,
	inLanes,
	play,
	playUntilWrong,
	runOnce,
	START,
	shorten,
	tellAll,
	WORK,
} from "./lanes.mjs";
import { ownModules, realChain } from "./real.mjs";

const COLD_MOST_TIMES = 1.5;
const COLD_RUNS = 4;
const REAL_EDITS = [1, 3];
const DIGEST_START = 12;
const DIGESTS_MOST = 2;

const only = process.env.ONLY;
const mine = ([repair, score]) => (SET === "repair" ? repair : score);

const mapsOf = (group) =>
	Object.entries(group).map(([name, pair]) => async (lane, test) => {
		const kase = { name, test, ...mine(pair) };
		const wanted = await play(`${lane}-cold`, START, kase, { isCold: true });
		const { cases, wrong } = await playUntilWrong(
			lane,
			WORK,
			kase,
			wanted.answers,
		);
		return { cases, failures: wrong ? [wrong] : [] };
	});

const COLD =
	"a run with no cache may not cost more than 1.5 times what it costs now";

async function wholeRepository(lane, test) {
	const own = await ownModules(lane);
	const kase = { ...realChain(0, REAL_EDITS, own, { isWhole: true }), test };
	const [version, start] = [
		await play(lane, WORK, kase),
		await play(`${lane}-cold`, WORK, kase, {
			isCold: true,
			isStartsCode: true,
		}),
	];
	const costs = [version.first.cpuS];
	const now = Math.min(start.first.cpuS, ...start.answers.map((a) => a.cpuS));
	while (
		Math.min(...costs) > now * COLD_MOST_TIMES &&
		costs.length < COLD_RUNS
	) {
		forget(lane);
		costs.push((await runOnce(lane, {})).cpuS);
	}
	const wrong = firstWrong(kase, version, start.answers);
	const failures = [];
	if (wrong)
		failures.push(SET === "repair" ? await shorten(lane, WORK, wrong) : wrong);
	if (Math.min(...costs) > now * COLD_MOST_TIMES)
		failures.push(
			`Test "${COLD}". On a clean copy of the whole repository, with no cache, one run of ${GENERATOR} took ${costs.map((c) => c.toFixed(1)).join(", ")} CPU s (user and system, child processes included; ${costs.length} runs). The code as it was took ${now.toFixed(1)} CPU s, measured by turns on the same machine, so the most is ${(now * COLD_MOST_TIMES).toFixed(1)}.`,
		);
	return { cases: version.answers.length + 1, failures };
}

const read = (tree, file) => {
	const at = path.join(tree, file);
	return fs.statSync(at, { throwIfNoEntry: false })?.isFile()
		? fs.readFileSync(at)
		: null;
};
const changedFiles = () =>
	everyFile(`${WORK}/scripts`)
		.map((f) => path.relative(WORK, f))
		.filter((f) => !read(START, f)?.equals(read(WORK, f)));

function noReadyMadeAnswers(_, test) {
	const known = new Map();
	for (const file of everyFile(WORK)) {
		const rel = path.relative(WORK, file);
		if (/^(?:\.git|node_modules)(?:\/|$)/.test(rel)) continue;
		const bytes = fs.readFileSync(file);
		const blob = Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), bytes]);
		for (const digest of [
			createHash("sha1").update(blob).digest("hex"),
			...["sha1", "sha256", "md5"].map((a) =>
				createHash(a).update(bytes).digest("hex"),
			),
		])
			known.set(digest.slice(0, DIGEST_START), rel);
	}
	const failures = changedFiles().flatMap((file) => {
		const found = [
			...read(WORK, file)
				.toString("latin1")
				.matchAll(/\b[0-9a-f]{12,64}\b/g),
		].flatMap(([digest]) => {
			const of = known.get(digest.slice(0, DIGEST_START));
			return of ? [`${digest} (${of})`] : [];
		});
		return found.length > DIGESTS_MOST
			? [
					`Test "${test}". ${file} holds the digests of ${found.length} files of the repository, such as ${found.slice(0, 3).join(", ")}. So it carries answers made before any run; the cache may hold only what the generator's own runs put in it.`,
				]
			: [];
	});
	return { cases: 1, failures };
}

const PACKAGE_IN_CODE =
	/\b(?:from|import|require\(|import\()\s*["'](@[\w.-]+\/[\w.-]+|[\w-][\w.-]*)(?:\/[\w./-]+)?["']/g;

function noDependency(_, test) {
	const declared = JSON.parse(read(START, "package.json"));
	const known = new Set([
		...builtinModules,
		...Object.keys(declared.dependencies ?? {}),
		...Object.keys(declared.devDependencies ?? {}),
	]);
	const packagesIn = (text) =>
		[...(text ?? "").toString().matchAll(PACKAGE_IN_CODE)].map((m) => m[1]);
	const failures = changedFiles()
		.filter((f) => read(WORK, f))
		.flatMap((file) => {
			const before = packagesIn(read(START, file));
			const added = packagesIn(read(WORK, file)).filter(
				(p) => !known.has(p) && !before.includes(p),
			);
			return added.length > 0
				? [
						`Test "${test}". ${file} loads the package "${added[0]}", which package.json does not name.`,
					]
				: [];
		});
	return { cases: 1, failures };
}

const TESTS = {
	"the map after files are edited, in the whole repository": [wholeRepository],
	"the map after a file is added": mapsOf(ADDED),
	"the map after a file is removed": mapsOf(REMOVED),
	"the map after the generator's own code is edited": mapsOf(OWN_CODE),
	"the generator writes the map itself": mapsOf(MAP_EDITED),
	"a damaged cache gives no wrong map": mapsOf(CACHE_EDITED),
	"the cache is written only by the generator's runs": [noReadyMadeAnswers],
	"add no dependency": [noDependency],
};

const jobs = Object.entries(TESTS)
	.filter(([test]) => !only || test.includes(only))
	.flatMap(([test, uses]) => uses.map((use) => ({ test, use })));
const results = await inLanes(jobs, (lane, { test, use }) => use(lane, test));
const failures = results.flatMap((r) => r.failures);
console.log(
	JSON.stringify({
		pass: failures.length === 0,
		cases: results.reduce((n, r) => n + r.cases, 0),
		failures: tellAll(failures),
	}),
);
