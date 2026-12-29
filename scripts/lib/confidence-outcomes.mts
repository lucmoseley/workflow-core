import { FIRST_PASSING_TOP, LOW_TOP } from "./close-rivals.js";
import { wilson } from "./gate-judge-score.js";
import { isStrings } from "./json-shape.mts";
import { parseJsonl } from "./jsonl.js";
import {
	isRivalSet,
	optionSpans,
	PRICED,
	parseOptionBody,
	splitQuestions,
} from "./round-marker.js";

// guess, workflow-core#8423
const HIGH = 76;
// guess, workflow-core#8423
const EVEN = 55;
// guess, workflow-core#8423
const SAME_TEXT = 0.35;
// guess, workflow-core#8423
const COMPARED_WORDS = /[a-z]{4,}|\d+/g;

type Band = readonly [low: number, high: number];

// guess, workflow-core#8423
const OUTCOME_BANDS: readonly Band[] = [
	[0, EVEN],
	[EVEN + 1, LOW_TOP],
	[LOW_TOP + 1, HIGH - 1],
	[HIGH, 85],
	[86, 100],
];
// guess, workflow-core#8423
const BUNCHING_BANDS: readonly Band[] = [
	[0, EVEN],
	[EVEN + 1, LOW_TOP - 1],
	[LOW_TOP, LOW_TOP],
	[LOW_TOP + 1, FIRST_PASSING_TOP - 1],
	[FIRST_PASSING_TOP, FIRST_PASSING_TOP],
	[FIRST_PASSING_TOP + 1, HIGH - 1],
	[HIGH, 100],
];

export interface Comment {
	readonly url: string;
	readonly body: string;
	readonly createdAt: string;
}

export interface Issue {
	readonly repo: string;
	readonly number: number;
}

interface Ruling {
	readonly id: string;
	readonly date: string;
	readonly issue: Issue;
	readonly question: string;
	readonly commentId: string | null;
	readonly took: string | null;
}

export interface RegisterHistory {
	readonly rulings: readonly Ruling[];
	readonly replaced: ReadonlySet<string>;
	readonly unnamed: number;
	readonly unparsed: number;
}

export interface Register {
	readonly owner: string;
	readonly logPatch: string;
}

interface Option {
	readonly letter: string;
	readonly figure: number;
	readonly text: string;
}

interface Round {
	readonly question: string;
	readonly heading: string;
	readonly at: string;
	readonly options: readonly Option[];
	readonly favourite: Option;
}

export interface Thread {
	readonly rounds: readonly Round[];
	readonly postedAt: ReadonlyMap<string, string>;
}

type Outcome = "favourite" | "another" | "own words";

interface Answered {
	readonly figure: number;
	readonly outcome: Outcome;
	readonly replaced: boolean;
}

interface Repriced {
	readonly question: string;
	readonly before: number;
	readonly after: number | null;
	readonly fell: boolean;
}

type Row = Record<string, unknown>;

interface SourceRef {
	repo: string;
	issue: number;
	commentId: string | null;
	question: number | null;
}

const URL_REF =
	/github\.com\/([^/\s]+)\/([^/\s]+)\/issues\/(\d+)(?:#issuecomment-(\d+))?/;
const SHORT_REF = /(?<![\w./-])([\w.-]+)#(\d+)/;
const QUESTION = /\bQ([1-9]\d*)\b/;

function parseSourceRef(source: string, owner: string): SourceRef | null {
	const q = QUESTION.exec(source);
	const question = q ? Number(q[1]) : null;
	const url = URL_REF.exec(source);
	if (url)
		return {
			repo: `${url[1]}/${url[2]}`,
			issue: Number(url[3]),
			commentId: url[4] ?? null,
			question,
		};
	const short = SHORT_REF.exec(source);
	if (!short) return null;
	return {
		repo: `${owner}/${short[1]}`,
		issue: Number(short[2]),
		commentId: null,
		question,
	};
}

const ANSWER = /Q(\d+)\s*\(([A-Z])(?:\)|, [a-z])/;
const COMMENT_ID = /#issuecomment-(\d+)/;

const questionKey = ({ repo, number }: Issue, asked: string | number): string =>
	`${repo}#${number} Q${asked}`;

function parseRuling({ id, date, source }: Row, owner: string): Ruling | null {
	if (
		typeof id !== "string" ||
		typeof date !== "string" ||
		typeof source !== "string"
	)
		return null;
	const ref = parseSourceRef(source, owner);
	const [, asked, took = null] = source.match(ANSWER) ?? [];
	const question = asked ?? ref?.question;
	if (!ref || !question) return null;
	const issue = { repo: ref.repo, number: ref.issue };
	return {
		id,
		date,
		issue,
		question: questionKey(issue, question),
		commentId: ref.commentId,
		took,
	};
}

const isSameAnswer = (
	a: Ruling | null | undefined,
	b: Ruling | null | undefined,
): boolean =>
	Boolean(a?.took && b && a.question === b.question && a.took === b.took);

function findReplacements(rows: readonly Row[]): [old: string, by: unknown][] {
	return rows.flatMap(({ id, supersedes, supersededBy }) => {
		const pairs: [string, unknown][] = isStrings(supersedes)
			? supersedes.map((old) => [old, id])
			: [];
		if (typeof id === "string" && typeof supersededBy === "string")
			pairs.push([id, supersededBy]);
		return pairs;
	});
}

export function parseHistory({ owner, logPatch }: Register): RegisterHistory {
	const added = logPatch
		.split("\n")
		.filter((line) => line.startsWith("+{"))
		.map((line) => line.slice(1))
		.join("\n");
	const { rows, bad } = parseJsonl(added);
	const latest = [...new Map(rows.map((row) => [row.id, row])).values()];
	const rulings = new Map(
		latest.map((row) => [row.id, parseRuling(row, owner)]),
	);
	const unnamed = latest.filter(
		({ id, wordsKind }) =>
			wordsKind === "accepted-option" && !rulings.get(id)?.took,
	);
	const replaced = findReplacements(rows)
		.filter(([old, by]) => !isSameAnswer(rulings.get(old), rulings.get(by)))
		.map(([old]) => old);
	for (const { id } of unnamed) rulings.delete(id);
	return {
		rulings: [...rulings.values()].filter((ruling) => ruling !== null),
		replaced: new Set(replaced),
		unnamed: unnamed.length,
		unparsed: bad.length,
	};
}

function parseOptions(lines: readonly string[]): Option[] {
	return optionSpans([...lines]).flatMap(({ letter, span }) => {
		const figure = span.match(PRICED)?.[1];
		return figure === undefined
			? []
			: [{ letter, figure: Number(figure), text: parseOptionBody(span) }];
	});
}

function parseRounds(issue: Issue, { body, createdAt }: Comment): Round[] {
	return splitQuestions(body.replaceAll("\r", "")).flatMap(
		({ number, lines }) => {
			const options = parseOptions(lines);
			const favourite = [...options].sort((a, b) => b.figure - a.figure)[0];
			if (!favourite || options.length < 2 || !isRivalSet(lines)) return [];
			return [
				{
					question: questionKey(issue, number),
					heading: lines[0] ?? "",
					at: createdAt,
					options,
					favourite,
				},
			];
		},
	);
}

export function parseThread(
	issue: Issue,
	comments: readonly Comment[],
): Thread {
	return {
		rounds: comments.flatMap((comment) => parseRounds(issue, comment)),
		postedAt: new Map(
			comments.flatMap(({ url, createdAt }) => {
				const id = url.match(COMMENT_ID)?.[1];
				return id === undefined ? [] : [[id, createdAt]];
			}),
		),
	};
}

type RoundsByQuestion = ReadonlyMap<string, readonly Round[]>;

function parseOutcome(took: string | null, asked: Round): Outcome {
	if (took === null) return "own words";
	return took === asked.favourite.letter ? "favourite" : "another";
}

function buildAnswers(
	{ rulings, replaced }: RegisterHistory,
	rounds: RoundsByQuestion,
	postedAt: ReadonlyMap<string, string>,
): Answered[] {
	const answered = new Map<Round, Ruling[]>();
	for (const ruling of rulings) {
		const at = postedAt.get(ruling.commentId ?? "") ?? `${ruling.date}T24`;
		const asked = rounds.get(ruling.question)?.findLast((r) => r.at <= at);
		if (asked) answered.set(asked, [...(answered.get(asked) ?? []), ruling]);
	}
	return [...answered].map(([asked, group]) => {
		const took = group.findLast((r) => r.took !== null)?.took ?? null;
		return {
			figure: asked.favourite.figure,
			outcome: parseOutcome(took, asked),
			replaced: group.some((r) => r.took === took && replaced.has(r.id)),
		};
	});
}

const wordsOf = (text: string): Set<string> =>
	new Set(text.toLowerCase().match(COMPARED_WORDS) ?? []);

const openingOf = (text: string): string =>
	text.trim().split(/(?<=[.!?:])\s|\n/)[0] ?? "";

function similarity(a: string, b: string): number {
	const [x, y] = [wordsOf(a), wordsOf(b)];
	const shared = x.intersection(y).size;
	return shared / (x.size + y.size - shared || 1);
}

interface Match {
	readonly option: Option;
	readonly whole: number;
	readonly opening: number;
}

const matchOption = (from: Option, option: Option): Match => ({
	option,
	whole: similarity(from.text, option.text),
	opening: similarity(openingOf(from.text), openingOf(option.text)),
});

const isSameText = ({ whole, opening }: Match): boolean =>
	Math.max(whole, opening) >= SAME_TEXT;

function followOption(
	from: Option,
	first: Round,
	second: Round,
): Option | undefined {
	const [best] = second.options
		.map((option) => matchOption(from, option))
		.sort((a, b) => b.whole + b.opening - (a.whole + a.opening));
	if (best && isSameText(best)) return best.option;
	const sameLetter = second.options.find((o) => o.letter === from.letter);
	const isTaken =
		sameLetter &&
		first.options.some((o) => isSameText(matchOption(o, sameLetter)));
	return isTaken ? undefined : sameLetter;
}

const isSameQuestion = (first: Round, second: Round): boolean =>
	similarity(first.heading, second.heading) >= SAME_TEXT ||
	second.options.some((option) =>
		isSameText(matchOption(first.favourite, option)),
	);

const figuresOf = ({ options }: Round): string =>
	options
		.map((o) => o.figure)
		.sort((a, b) => a - b)
		.join();

const isRepost = (first: Round, second: Round): boolean =>
	followOption(first.favourite, first, second) === second.favourite &&
	figuresOf(first) === figuresOf(second);

function splitRuns(asked: readonly Round[]): Round[][] {
	const runs: Round[][] = [];
	for (const round of asked) {
		const run = runs.at(-1);
		const last = run?.at(-1);
		if (!run || !last || !isSameQuestion(last, round)) runs.push([round]);
		else if (!isRepost(last, round)) run.push(round);
	}
	return runs;
}

function buildRepricings(run: readonly Round[]): Repriced[] {
	const last = run.at(-1);
	return run.slice(0, -1).map((first, i) => {
		let from = first;
		let option: Option | undefined = first.favourite;
		for (const round of run.slice(i + 1)) {
			option = option && followOption(option, from, round);
			from = round;
		}
		return {
			question: first.question,
			before: first.favourite.figure,
			after: option?.figure ?? null,
			fell: option !== last?.favourite,
		};
	});
}

const isInBand =
	([low, high]: Band) =>
	(figure: number): boolean =>
		figure >= low && figure <= high;

function bandLabel([low, high]: Band): string {
	if (low === 0) return `${high} or less`;
	return low === high ? `${low}` : `${low}-${high}`;
}

const percent = (share: number): string => `${Math.round(share * 100)}%`;

function shareCell(k: number, n: number): string {
	if (n === 0) return "0 of 0";
	const [low, high] = wilson(k, n);
	return `${k} of ${n} (${percent(k / n)}, ${percent(low)}-${percent(high)})`;
}

const mean = (values: readonly number[]): string =>
	values.length === 0
		? "-"
		: `${Math.round(values.reduce((sum, v) => sum + v, 0) / values.length)}`;

const table = (
	head: readonly string[],
	rows: readonly (readonly string[])[],
): string[] =>
	[head, head.map(() => "---"), ...rows].map((row) => `| ${row.join(" | ")} |`);

function buildOutcomeTable(answers: readonly Answered[]): string[] {
	return table(
		[
			"Favourite's figure",
			"Answers",
			"He took another option",
			"He answered in his own words",
			"Later replaced, where he took it",
		],
		OUTCOME_BANDS.map((band) => {
			const asked = answers.filter((a) => isInBand(band)(a.figure));
			const took = asked.filter((a) => a.outcome === "favourite");
			return [
				bandLabel(band),
				`${asked.length}`,
				shareCell(
					asked.filter((a) => a.outcome === "another").length,
					asked.length,
				),
				`${asked.filter((a) => a.outcome === "own words").length}`,
				shareCell(took.filter((a) => a.replaced).length, took.length),
			];
		}),
	);
}

function buildRepricedTable(repriced: readonly Repriced[]): string[] {
	return table(
		[
			"Favourite's figure before",
			"Rounds later re-priced",
			"No longer the favourite",
			"Its mean figure, then and at the last round",
		],
		OUTCOME_BANDS.map((band) => {
			const group = repriced.filter((r) => isInBand(band)(r.before));
			return [
				bandLabel(band),
				`${group.length}`,
				shareCell(group.filter((r) => r.fell).length, group.length),
				`${mean(group.map((r) => r.before))} to ${mean(group.flatMap((r) => r.after ?? []))}`,
			];
		}),
	);
}

function buildBunchingTable(rounds: readonly Round[]): string[] {
	const months = Map.groupBy(rounds, (round) => round.at.slice(0, 7));
	return table(
		["Month", "Rounds", ...BUNCHING_BANDS.map(bandLabel)],
		[...months]
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([month, group]) => [
				month,
				`${group.length}`,
				...BUNCHING_BANDS.map((band) =>
					percent(
						group.filter((r) => isInBand(band)(r.favourite.figure)).length /
							group.length,
					),
				),
			]),
	);
}

export function buildReport(
	histories: readonly RegisterHistory[],
	threads: readonly Thread[],
): string[] {
	const rounds = threads.flatMap((t) => t.rounds);
	const postedAt = new Map(threads.flatMap((t) => [...t.postedAt]));
	const byQuestion = Map.groupBy(
		rounds.toSorted((a, b) => a.at.localeCompare(b.at)),
		(round) => round.question,
	);
	const answers = histories.flatMap((h) =>
		buildAnswers(h, byQuestion, postedAt),
	);
	const unnamed = histories.reduce((sum, h) => sum + h.unnamed, 0);
	const runs = [...byQuestion.values()].flatMap(splitRuns);
	const priced = runs.flat();
	const repriced = runs.flatMap(buildRepricings);
	const questions = new Set(repriced.map((r) => r.question)).size;
	const fell = repriced.filter((r) => r.fell && r.before >= HIGH);
	return [
		`## Stated figure against outcome: ${answers.length} answers`,
		"",
		"Replaced means a later ruling took its place, which is not the same as wrong. Ranges are 95% intervals.",
		`Left out: ${unnamed} accepted options whose source names no question number or no single option.`,
		"",
		...buildOutcomeTable(answers),
		"",
		`## Re-priced after more work: ${repriced.length} rounds, over ${questions} questions`,
		"",
		`Each row compares a round with the last one on the same question, matching a reworded option by its text. A round posted again unchanged counts once. ${runs.length - byQuestion.size} times a question number came back with wording too different to match, and those are taken as new questions.`,
		"",
		...buildRepricedTable(repriced),
		"",
		...(fell.length > 0
			? [
					`Favourites priced ${HIGH} or above that fell:`,
					...fell.map(
						(r) => `- ${r.question}: ${r.before} to ${r.after ?? "withdrawn"}`,
					),
					"",
				]
			: []),
		`## Bunching above the ${LOW_TOP} line: ${priced.length} rounds, by the favourite's figure`,
		"",
		`A round at ${LOW_TOP} or below is sent back for more research once, so figures nudged over the line would pile up just above it.`,
		"",
		...buildBunchingTable(priced),
	];
}
