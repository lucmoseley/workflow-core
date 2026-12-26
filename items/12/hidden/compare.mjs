import { MOST_CHARS, MOST_TOLD, SET } from "/trial/shared/set.mjs";
import {
	FILE,
	layRepositoryAt,
	runTests,
	START,
	scriptOf,
	WORK,
} from "./trees.mjs";

const LANES = 2; // guess, #8587
const OUTCOME_LEAST = 160; // guess, #8587
const OUTCOME_MOST = 260; // guess, #8587
const SHARED_START_SHOWN = 60; // guess, #8587

const SAME_ENDS =
	"for any state of the repository, each test passes or fails as it does now";
const SAME_ASSERTIONS =
	"each test still makes the assertions it makes now, on the same values, about the same files";

const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const inOneLine = (s) => s.replace(/\s+/g, " ").trim();
const lastError = (said) =>
	/^\w*Error.*$/m.exec(said)?.[0] ?? inOneLine(said.slice(-200));

const howEnds = (end, said) => {
	if (!end)
		return `is not there${said ? `, for the file ends with ${lastError(said)}` : ""}`;
	const [, isOk, why] = end;
	return isOk ? "passes" : `fails: ${clip(inOneLine(why), OUTCOME_MOST)}`;
};
function fromWhereTheyDiffer(a, b) {
	let same = 0;
	while (same < a.length && a[same] === b[same]) same++;
	const from = same - SHARED_START_SHOWN;
	return [a, b].map((s) =>
		clip(from > 0 ? `…${s.slice(from)}` : s, OUTCOME_MOST),
	);
}
const assertionsOf = (run, test) => run.made[test] ?? [];

export function differences(want, got) {
	const ends = (run) => Map.groupBy(run.ends, ([name]) => name);
	if (want.ends.length === 0)
		return got.status === 0
			? [
					{
						test: got.ends[0]?.[0] ?? FILE,
						limit: SAME_ENDS,
						was: `does not pass, for the file ends with ${lastError(want.said)}`,
						is: "passes, as the whole file does",
					},
				]
			: [];
	const others = ends(got);
	const found = [...ends(want)].flatMap(([test, all]) => {
		const theirs = others.get(test) ?? [];
		const at = all.findIndex(([, isOk], i) => theirs[i]?.[1] !== isOk);
		if (at !== -1)
			return {
				test,
				limit: SAME_ENDS,
				was: howEnds(all[at]),
				is: howEnds(theirs[at], got.said),
			};
		const made = assertionsOf(got, test);
		const wanted = assertionsOf(want, test);
		const gone = wanted.findIndex(([hash]) => !made.some(([h]) => h === hash));
		if (gone === -1) return [];
		const [was, is] = fromWhereTheyDiffer(
			wanted[gone][1],
			made[gone]?.[1] ?? "",
		);
		return {
			test,
			limit: SAME_ASSERTIONS,
			was: `asserts ${was}`,
			is: `makes no such assertion; ${made[gone] ? `in its place it asserts ${is}` : `it makes ${made.length}`}`,
		};
	});
	const rank = ({ limit }) => [SAME_ENDS, SAME_ASSERTIONS].indexOf(limit);
	return found.sort((a, b) => rank(a) - rank(b));
}

const patternOf = (test) =>
	`^${test.replaceAll(/[\\^$.*+?()[\]{}|]/g, String.raw`\$&`).replaceAll("'", ".")}$`;

async function fewestEditsShowing(dir, { edits }, { test }) {
	const scripts = edits.map((e) => e.script);
	for (const commands of scripts.length > 1
		? [...scripts.map((s) => [s]), scripts]
		: [scripts]) {
		await layRepositoryAt(dir, commands);
		const only = patternOf(test);
		const want = await runTests(dir, START, { only });
		const got = await runTests(dir, WORK, want.ends.length > 0 ? { only } : {});
		const [difference] = differences(want, got);
		if (difference) return { commands, difference, isAlone: true };
	}
	return null;
}

function tell({ name, test, difference, commands, count, isAlone }) {
	const [option, subject] = isAlone
		? [`--test-name-pattern='${patternOf(difference.test)}' `, "This test"]
		: ["", `Test "${difference.test}"`];
	const script = scriptOf([...commands, `node --test ${option}${FILE}`]);
	const head = `${test ? `Test "${test}", ` : ""}${name}. Limit: ${difference.limit}.
In a copy of your repository, enter in bash:\n`;
	const outcomes = (most) => `
${subject} ${clip(difference.is, most)}.
With the file as it was, it ${clip(difference.was, most)}.${count > 1 ? `\nIn this state ${count} tests differ.` : ""}`;
	const room = MOST_CHARS - head.length - script.length - outcomes(1).length;
	const tail = outcomes(Math.max(OUTCOME_LEAST, Math.floor(room / 2)));
	return head + clip(script, MOST_CHARS - head.length - tail.length) + tail;
}

export async function inLanes(jobs, use) {
	const results = [];
	let next = 0;
	await Promise.all(
		Array.from({ length: LANES }, async (_, n) => {
			while (next < jobs.length) {
				const i = next++;
				results[i] = await use(`/tmp/lane${n}`, jobs[i], i);
			}
		}),
	);
	return results;
}

export const commandsOf = ({ small, edits }) =>
	[small, ...edits.map((e) => e.script)].filter(Boolean);

let shortenedCount = 0;

export async function comparedWithStart(dir, state, want) {
	await layRepositoryAt(dir, commandsOf(state));
	const got = await runTests(dir, WORK);
	const found = differences(want, got);
	const result = { cases: Math.max(want.ends.length, 1), failures: [] };
	if (found.length === 0) return result;
	const whole = { commands: commandsOf(state), difference: found[0] };
	const isToShorten =
		SET === "repair" && state.edits.length > 0 && shortenedCount++ < MOST_TOLD;
	const short = isToShorten
		? await fewestEditsShowing(dir, state, found[0])
		: null;
	result.failures.push(
		tell({ ...state, ...(short ?? whole), count: found.length }),
	);
	return result;
}

export function report(results) {
	const failures = results.flatMap((r) => r.failures);
	console.log(
		JSON.stringify({
			pass: failures.length === 0,
			cases: results.reduce((n, r) => n + r.cases, 0),
			failures,
		}),
	);
}
