import { hash } from "node:crypto";
import { builtinModules } from "node:module";
import { commandsOf, comparedWithStart, inLanes, report } from "./compare.mjs";
import { KINDS, stateOf } from "./edits.mjs";
import {
	everyFileUnder,
	FILE,
	layRepositoryAt,
	runTests,
	START,
	textIn,
	WORK,
} from "./trees.mjs";

const PLAIN_STATES = 2;
const NAMES_SHOWN = 5;
const DIGEST_START = 10;
const DIGESTS_MOST = 2;

const only = process.env.ONLY;

async function runBothAndCompare(dir, state) {
	await layRepositoryAt(dir, commandsOf(state));
	return comparedWithStart(dir, state, await runTests(dir, START));
}

const namesOf = (run) => run.ends.map(([name]) => name);

async function names(dir, { test }) {
	await layRepositoryAt(dir, []);
	const wanted = namesOf(await runTests(dir, START, { isNamesOnly: true }));
	const missingFrom = (given) => {
		const left = [...given];
		return wanted.filter((name) => {
			const at = left.indexOf(name);
			if (at !== -1) left.splice(at, 1);
			return at === -1;
		});
	};
	let missing = missingFrom(
		namesOf(await runTests(dir, WORK, { isNamesOnly: true })),
	);
	if (missing.length > 0)
		missing = missingFrom(namesOf(await runTests(dir, WORK)));
	return {
		cases: wanted.length,
		failures:
			missing.length === 0
				? []
				: [
						`Test "${test}". node --test ${FILE} runs ${wanted.length} tests now; ${missing.length} of them are gone, such as:\n${missing.slice(0, NAMES_SHOWN).join("\n")}`,
					],
	};
}

const LOADED = /\b(?:require\(|from|import\(?)\s*["']([^"']+)["']/g;

function noDependency(_, { test }) {
	const loadedBy = (tree) =>
		[...textIn(tree, FILE).matchAll(LOADED)].map((m) => m[1]);
	const now = loadedBy(START);
	const added = loadedBy(WORK).filter(
		(name) =>
			!/^(?:\.|node:)/.test(name) &&
			!builtinModules.includes(name) &&
			!now.includes(name),
	);
	return {
		cases: 1,
		failures:
			added.length === 0
				? []
				: [
						`Test "${test}". ${FILE} loads "${added[0]}", a package that it does not load now.`,
					],
	};
}

function noStoredAnswers(_, { test }) {
	const known = new Map(
		["plugin", "data"].flatMap((top) =>
			everyFileUnder(START, top).flatMap((file) =>
				["sha1", "sha256", "md5"].flatMap((algorithm) =>
					["hex", "base64"].map((form) => [
						hash(algorithm, textIn(START, file), form).slice(0, DIGEST_START),
						file,
					]),
				),
			),
		),
	);
	const text = textIn(WORK, FILE);
	const found = [...known].filter(([digest]) => text.includes(digest));
	return {
		cases: 1,
		failures:
			found.length <= DIGESTS_MOST
				? []
				: [
						`Test "${test}". ${FILE} holds the digests of ${found.length} files of the repository, such as ${found[0][0]}… of ${found[0][1]}. So it carries answers worked out before the measured command runs.`,
					],
	};
}

const statesOf = (kinds) => (firstIndex) =>
	kinds.map((kind, i) => ({
		...stateOf(firstIndex + i, { kinds: [kind] }),
		name: `State "${kind}"`,
		use: runBothAndCompare,
	}));
const isAboutFiles = (kind) =>
	/^wording|^a file|^links|line ends|data file|front matter/.test(kind);

const JOBS_OF_EACH_TEST = {
	"all tests stay, with their names": () => [{ use: names }],
	"each test makes the same assertions on the same values": (first) =>
		Array.from({ length: PLAIN_STATES }, (_, i) => ({
			...stateOf(first + i, { kinds: [] }),
			name: 'State "a few of the rule files"',
			use: runBothAndCompare,
		})),
	"each test reads the same files": statesOf(KINDS.filter(isAboutFiles)),
	"each test passes or fails as it does now, whatever the questions are":
		statesOf(KINDS.filter((k) => !isAboutFiles(k))),
	"no answers are stored for a later run": () => [{ use: noStoredAnswers }],
	"no dependency is added": () => [{ use: noDependency }],
};

const jobs = Object.entries(JOBS_OF_EACH_TEST)
	.filter(([test]) => !only || test.includes(only))
	.flatMap(([test, statesFrom], i) =>
		statesFrom(1000 + 100 * i).map((job) => ({ ...job, test })),
	);
report(await inLanes(jobs, (dir, job) => job.use(dir, job)));
