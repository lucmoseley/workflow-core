const STOPWORDS = new Set(
	"a an the and or but of to in on at by for from with without into onto over under is are was were be been being it its it's this that these those as not no so do does did done make makes making one each every any all when where which who what why how than then too very can cannot could would should will just only also more less most first own same other their them they there here via per our we you your i my me us up out off before after again once still yet across about spec".split(
		" ",
	),
);
const SIMILAR_MIN_SCORE = 6;
const SIMILAR_TOP = 3;

/** @param {string} title */
const titleWords = (title) =>
	title
		.toLowerCase()
		.replace(/[`'"“”‘’#:,.()[\]!?;]/g, " ")
		.split(/[\s\-_/]+/)
		.filter((w) => w && /[a-z]/.test(w));

/** @param {string} title */
const contentWords = (title) =>
	[...new Set(titleWords(title))].filter(
		(w) => !STOPWORDS.has(w) && w.length > 2,
	);

/** @param {string} w */
const stem = (w) => w.replace(/(ing|ed|es|s|al)$/, "");

/**
 * @param {string} query
 * @param {{number: number, title: string, state: string}[]} issues
 */
function similarOpen(query, issues) {
	/** @type {Map<string, number>} */
	const df = new Map();
	const titles = [query, ...issues.map((i) => i.title)];
	for (const t of titles)
		for (const w of new Set(titleWords(t))) df.set(w, (df.get(w) || 0) + 1);
	const idf = (/** @type {string} */ w) =>
		Math.log(titles.length / (df.get(w) || 1));
	const words = contentWords(query);
	return issues
		.filter((i) => i.state.toUpperCase() === "OPEN")
		.map((i) => {
			const stems = new Set(contentWords(i.title).map(stem));
			let score = 0;
			for (const w of words) if (stems.has(stem(w))) score += idf(w);
			return { number: i.number, title: i.title, score };
		})
		.filter((c) => c.score >= SIMILAR_MIN_SCORE)
		.sort((a, b) => b.score - a.score)
		.slice(0, SIMILAR_TOP);
}

/** @param {readonly number[]} numbers */
const buildDistinctFromHint = (numbers) =>
	`--distinct-from ${numbers.join(",")}.`;

/**
 * @param {readonly number[]} unchecked
 * @param {readonly number[]} found
 */
const buildSimilarRefusal = (unchecked, found) =>
	`Nothing filed: ${unchecked.map((n) => `#${n}`).join(", ")} ${unchecked.length === 1 ? "is" : "are"} not yet checked. Read each listed issue. A duplicate is not filed — add to it instead; a natural parent is --parent. Where every one is different, re-run with ${buildDistinctFromHint(found)}`;

/** @param {string} text */
const readDistinctFromHint = (text) =>
	/--distinct-from ([\d,]+)\.$/m.exec(text)?.[1] ?? null;

// guess, workflow-core#7168
const FILER_RUNS = 3;

/**
 * workflow-core#7168
 * @template {{status: number|null, stderr?: string|null}} R
 * @param {readonly string[]} args
 * @param {(args: string[]) => R} file
 * @returns {R}
 */
function fileDistinctFromSimilar(args, file) {
	let ran = file([...args]);
	let named = null;
	for (let runs = 1; runs < FILER_RUNS; runs++) {
		const hint =
			ran.status === 2 ? readDistinctFromHint(ran.stderr || "") : null;
		if (hint === null || hint === named) break;
		named = hint;
		ran = file([...args, "--distinct-from", hint]);
	}
	return ran;
}

module.exports = {
	buildSimilarRefusal,
	fileDistinctFromSimilar,
	similarOpen,
};
