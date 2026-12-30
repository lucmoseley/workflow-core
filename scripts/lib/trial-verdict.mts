import { TIMEOUT_EXIT } from "./budget-exit.mts";
import {
	noVerdictWhy,
	parseFailingRun,
	parseFailingTests,
} from "./suite-output.js";

export interface CheckRun {
	readonly status: number | null;
	readonly out: string;
}

type Naming =
	| { readonly names: "nothing" }
	| {
			readonly names: "verdict lines" | "own words";
			readonly testFiles: readonly string[];
	  };

export type Check = Naming & {
	readonly id: string;
	readonly command: string;
};

export interface Red {
	readonly id: string;
	readonly tests: readonly string[];
	readonly out: string;
	readonly namesNoTestFile: boolean;
}

interface Standing {
	readonly id: string;
	readonly isComparedByTest: boolean;
}

interface Verdict {
	readonly broken: readonly Red[];
	readonly standing: readonly Standing[];
	readonly cleared: readonly string[];
}

const readLineHeads = (out: string): Set<string> =>
	new Set(
		out
			.split("\n")
			.map((line) => /^(?:FAIL\s+)?([^\s"'`(),:]+)/.exec(line)?.[1] ?? ""),
	);

const whyNoVerdict = (status: number | null): string | null =>
	status === TIMEOUT_EXIT ? "ran past its time limit" : noVerdictWhy(status);

export function readReds(check: Check, run: CheckRun): Red[] {
	if (run.status === 0) return [];
	const why = whyNoVerdict(run.status);
	if (why !== null)
		throw new Error(`\`${check.command}\` ${why}:\n${run.out.trim()}`);
	const whole = { id: check.id, tests: [], out: run.out };
	if (check.names === "nothing") return [{ ...whole, namesNoTestFile: false }];
	const { names, testFiles } = check;
	const listed =
		names === "verdict lines"
			? parseFailingRun(run.out).files.filter((f) => testFiles.includes(f))
			: [];
	const heads = readLineHeads(run.out);
	const named =
		listed.length > 0 ? listed : testFiles.filter((file) => heads.has(file));
	if (named.length === 0) return [{ ...whole, namesNoTestFile: true }];
	const tests = parseFailingTests(run.out);
	return named.map((id) => ({
		id,
		tests: tests.filter((t) => t.file === id).map((t) => t.test),
		out: run.out,
		namesNoTestFile: false,
	}));
}

const isComparable = (red: Red, pin: Red): boolean =>
	red.tests.length > 0 && pin.tests.length > 0;

const isStanding = (red: Red, pin: Red): boolean =>
	!isComparable(red, pin) || red.tests.every((t) => pin.tests.includes(t));

export function compareReds(
	first: readonly Red[],
	again: readonly Red[],
	pin: readonly Red[],
): Verdict {
	const blind = pin.find((r) => r.namesNoTestFile);
	if (blind)
		throw new Error(
			`${blind.id} fails on the current pin too, naming no test file:\n${blind.out.trim()}`,
		);
	const onPin = new Map(pin.map((r) => [r.id, r]));
	const broken: Red[] = [];
	const standing: Standing[] = [];
	for (const red of again) {
		const old = onPin.get(red.id);
		if (old === undefined || !isStanding(red, old)) broken.push(red);
		else
			standing.push({ id: red.id, isComparedByTest: isComparable(red, old) });
	}
	return {
		broken,
		standing,
		cleared: first
			.filter((r) => !again.some((a) => a.id === r.id))
			.map((r) => r.id),
	};
}

export const buildCoverToken = (repo: string, id: string): string =>
	`\`${repo}:${id}\``; // ruling:R8625-5
