import {
	noVerdictWhy,
	parseFailingRun,
	parseFailingTests,
} from "./suite-output.js";

export interface CheckRun {
	readonly status: number | null;
	readonly out: string;
}

export interface Check {
	readonly id: string;
	readonly command: string;
	readonly testFiles: readonly string[] | null;
}

export interface Red {
	readonly id: string;
	readonly tests: readonly string[];
	readonly out: string;
	readonly namesNoTestFile: boolean;
}

export interface Verdict {
	readonly broken: readonly Red[];
	readonly standing: readonly string[];
	readonly cleared: readonly string[];
}

const fileNamed = (out: string, file: string): boolean =>
	out.split(/[\s"'`(),:]+/).includes(file);

export function readReds(check: Check, run: CheckRun): Red[] {
	if (run.status === 0) return [];
	const why = noVerdictWhy(run.status);
	if (why !== null)
		throw new Error(`\`${check.command}\` ${why}:\n${run.out.trim()}`);
	const { testFiles } = check;
	const whole = { id: check.id, tests: [], out: run.out };
	if (testFiles === null) return [{ ...whole, namesNoTestFile: false }];
	const listed = parseFailingRun(run.out).files;
	const named =
		listed.length > 0
			? listed
			: testFiles.filter((file) => fileNamed(run.out, file));
	if (named.length === 0) return [{ ...whole, namesNoTestFile: true }];
	const tests = parseFailingTests(run.out);
	return named.map((id) => ({
		id,
		tests: tests.filter((t) => t.file === id).map((t) => t.test),
		out: run.out,
		namesNoTestFile: false,
	}));
}

const isStanding = (red: Red, pin: Red): boolean =>
	red.tests.length === 0 ||
	pin.tests.length === 0 ||
	red.tests.every((t) => pin.tests.includes(t));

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
	const stands = (red: Red): boolean => {
		const old = onPin.get(red.id);
		return old !== undefined && isStanding(red, old);
	};
	return {
		broken: again.filter((r) => !stands(r)),
		standing: again.filter(stands).map((r) => r.id),
		cleared: first
			.filter((r) => !again.some((a) => a.id === r.id))
			.map((r) => r.id),
	};
}

export const buildCoverToken = (repo: string, id: string): string =>
	`\`${repo}:${id}\``; // ruling:R8625-5
