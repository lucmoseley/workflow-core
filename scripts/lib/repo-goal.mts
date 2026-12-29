import { wilson } from "./gate-judge-score.js";
import { objectOrThrow, objectsOrThrow, oneOf } from "./json-shape.mts";

// guess, workflow-core#8645
export const SAMPLE_SIZE = 25;
// guess, workflow-core#8627
const OPENING_CHARS = 600;
const MARKS = ["step", "support", "neither"] as const;

interface DrawnTicket {
	readonly number: number;
	readonly title: string;
	readonly opening: string;
}
interface RepoSample {
	readonly repo: string;
	readonly purpose: string;
	readonly tickets: readonly DrawnTicket[];
}
export interface GoalSample {
	readonly window: { readonly start: string; readonly end: string };
	readonly repos: readonly RepoSample[];
}
export type GoalMarks = Readonly<
	Record<(typeof MARKS)[number], readonly number[]>
>;

const buildMarks = (
	numbersOf: (mark: (typeof MARKS)[number]) => number[],
): GoalMarks => ({
	step: numbersOf("step"),
	support: numbersOf("support"),
	neither: numbersOf("neither"),
});

export const findPurpose = (claudeMd: string): string | null =>
	/^## Project\n+(?!#)(.+)$/m.exec(claudeMd)?.[1] ?? null;

export const drawTickets = (
	closed: readonly { number: number; title: string; body: string }[],
): DrawnTicket[] =>
	closed
		.map((ticket) => ({ ticket, key: Math.random() }))
		.sort((a, b) => a.key - b.key)
		.slice(0, SAMPLE_SIZE)
		.map(({ ticket }) => ({
			number: ticket.number,
			title: ticket.title,
			opening: ticket.body.slice(0, OPENING_CHARS),
		}));

export function parseSample(v: unknown, what: string): GoalSample {
	const o = objectOrThrow(v, what);
	const window = objectOrThrow(o.window, `${what}: window`, {
		start: "string",
		end: "string",
	});
	return {
		window: { start: window.start, end: window.end },
		repos: objectsOrThrow(o.repos, `${what}: repos`, {
			repo: "string",
			purpose: "string",
		}).map((r) => ({
			repo: r.repo,
			purpose: r.purpose,
			tickets: objectsOrThrow(r.tickets, `${what}: ${r.repo}`, {
				number: "number",
				title: "string",
				opening: "string",
			}).map((t) => ({
				number: t.number,
				title: t.title,
				opening: t.opening,
			})),
		})),
	};
}

export function joinMarks(
	sample: GoalSample,
	marks: unknown,
	what: string,
): Map<string, GoalMarks> {
	const byRepo = objectOrThrow(marks, what);
	return new Map(
		sample.repos.map(({ repo, tickets }) => {
			const given = objectOrThrow(byRepo[repo], `${what}: ${repo}`);
			const marked = tickets.map(({ number }) => ({
				number,
				mark: oneOf(MARKS, given[number], `${what}: ${repo}#${number}`),
			}));
			return [
				repo,
				buildMarks((mark) =>
					marked.filter((t) => t.mark === mark).map((t) => t.number),
				),
			];
		}),
	);
}

export function parseGoal(v: unknown, what: string): GoalMarks | null {
	if (v === null) return null;
	const o = objectOrThrow(v, what);
	return buildMarks((mark) => {
		const list = o[mark];
		if (!Array.isArray(list) || !list.every((n) => typeof n === "number"))
			throw new Error(`${what}: ${mark} is not a list of numbers`);
		return list;
	});
}

export function buildGoalText(goal: GoalMarks): string {
	const steps = goal.step.length;
	const read = steps + goal.support.length + goal.neither.length;
	const [low, high] = wilson(steps, read);
	const percent = (n: number) => `${Math.round(n * 100)}%`;
	return `${percent(steps / read)} (${percent(low)}–${percent(high)}), ${steps} of ${read}`;
}
