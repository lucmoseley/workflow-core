#!/usr/bin/env node

const path = require("node:path");
const { runCheck } = require("./lib/check");
const {
	DATA_FILES,
	FIGURE_ID,
	assertDataIdsKnown,
	compileAllowlist,
	dataFileSelfExemption,
	loadRetiredVocabulary,
	parseEntries,
	readMap,
	readTextLines,
	parseRetiredVocabularyText,
	repoRelative,
	reportAnchors,
	reportPins,
	reportWholeFile,
	resolveAllowlist,
	scanScope,
	mapSkipLine,
} = require("./lib/doc-map");
const { caught } = require("./lib/caught.js");
const { escapeRe } = require("./lib/regex-group.mts");
const { reportGroupedHits } = require("./lib/grouped-hits");

/**
 * @param {string} literal
 */
function fromLiteral(literal) {
	const body = escapeRe(literal.replace(/`/g, "").trim()).replace(
		/\s+/g,
		"[\\s`]+",
	);
	return body ? new RegExp(body, "i") : null;
}

/**
 * @param {{patterns: {source: string, pattern: RegExp}[]}} list
 * @param {string} text
 */
function phrasesOn(list, text) {
	/** @type {string|null} */
	let plain = null;
	const buildPlainLine = () => {
		if (plain === null) plain = text.replace(/[*_]+/g, "");
		return plain;
	};
	return list.patterns.filter(
		(p) => p.pattern.test(text) || p.pattern.test(buildPlainLine()),
	);
}

/** @typedef {import("./lib/check").Ctx} Ctx */

/**
 * @typedef {{
 *   entry: string,
 *   patterns: {source: string, pattern: RegExp}[],
 *   allow: import("./lib/doc-map").CompiledAllowRow[],
 * }} PhraseList
 */

/**
 * @typedef {{
 *   hits: {entry: string, phrase: string, file: string, line: number, text: string}[],
 *   anchorNotes: import("./lib/doc-map").AnchorNote[],
 *   pinNotes: import("./lib/doc-map").PinNote[],
 *   wholeFileNotes: import("./lib/doc-map").WholeFileNote[],
 *   allowed: number,
 * }} Tally
 */

/**
 * @param {Ctx} ctx
 * @param {string} root
 * @param {string} dataFile
 * @param {boolean} allowEmpty
 * @returns {Record<string, import("./lib/doc-map").RetiredVocabularyEntry>}
 */
function loadVocab(ctx, root, dataFile, allowEmpty) {
	try {
		return loadRetiredVocabulary(path.resolve(root, dataFile), { allowEmpty });
	} catch (e) {
		return ctx.broken(
			e instanceof Error && caught(e).code === "ENOENT"
				? `retired-vocabulary data file ${dataFile} is missing — every ` +
						"phrase lives there, so a scan without it finds nothing and " +
						"reads exactly like a repo carrying no retired wording."
				: `retired-vocabulary data file unreadable — ${e instanceof Error ? e.message : e}`,
		);
	}
}

/**
 * @param {Ctx} ctx
 * @param {{
 *   figures: import("./lib/doc-map").Entry[],
 *   vocabData: Record<string, import("./lib/doc-map").RetiredVocabularyEntry>,
 *   mapRel: string,
 *   dataFile: string,
 * }} at
 */
function assertEntriesCovered(ctx, { figures, vocabData, mapRel, dataFile }) {
	const owed = figures
		.filter((fig) => parseRetiredVocabularyText(fig.lines) !== null)
		.map((fig) => fig.id);
	const uncovered = owed.filter((id) => !vocabData[id]);
	if (uncovered.length > 0)
		ctx.broken(
			`${uncovered.join(", ")} carr(y) a Retired vocabulary bullet in ` +
				`${mapRel} but no key in ${dataFile}, so their retired wording is ` +
				"scanned by nothing. Add each entry's phrases to the data file — " +
				"the literal, with a stem where the literal would under-match. An " +
				"entry that retires no wording carries no bullet at all: the label " +
				"is the declaration, so it cannot be used to say there is none.",
		);
}

/**
 * @param {import("./lib/doc-map").RetiredVocabularyEntry["phrases"]} phrases
 */
function phrasePatterns(phrases) {
	/** @type {PhraseList["patterns"]} */
	const patterns = [];
	/** @type {string[]} */
	const spans = [];
	for (const phrase of phrases) {
		if (phrase.stem)
			patterns.push({
				source: phrase.stem,
				pattern: new RegExp(phrase.stem, "i"),
			});
		else if (phrase.literal) {
			const pattern = fromLiteral(phrase.literal);
			if (pattern) patterns.push({ source: phrase.literal.trim(), pattern });
			else spans.push(phrase.literal);
		}
	}
	return { patterns, spans };
}

/**
 * @param {Record<string, import("./lib/doc-map").RetiredVocabularyEntry>} vocabData
 */
function buildLists(vocabData) {
	/** @type {PhraseList[]} */
	const lists = [];
	/** @type {{entry: string, spans: string[]}[]} */
	const unscanned = [];
	for (const [id, entry] of Object.entries(vocabData)) {
		const { patterns, spans } = phrasePatterns(entry.phrases);
		if (patterns.length > 0)
			lists.push({
				entry: id,
				patterns,
				allow: compileAllowlist(entry.allowlist),
			});
		if (spans.length > 0) unscanned.push({ entry: id, spans });
	}
	return { lists, unscanned };
}

/**
 * @param {{file: string, lines: string[], skip: ReturnType<typeof mapSkipLine>}} at
 * @param {PhraseList} list
 * @param {Tally} tally
 */
function scanList({ file, lines, skip }, list, tally) {
	const {
		allows,
		notes,
		pins,
		wholeFileNotes: wf,
	} = resolveAllowlist(
		list.allow,
		file,
		lines,
		(text) => phrasesOn(list, text).length > 0,
	);
	for (const note of notes)
		tally.anchorNotes.push({ entry: list.entry, ...note });
	for (const note of pins) tally.pinNotes.push({ entry: list.entry, ...note });
	for (const note of wf)
		tally.wholeFileNotes.push({ entry: list.entry, ...note });
	for (const [i, line] of lines.entries()) {
		if (skip?.(i)) continue;
		const matched = phrasesOn(list, line);
		if (matched.length === 0) continue;
		const no = i + 1;
		if (allows(no)) {
			tally.allowed += matched.length;
			continue;
		}
		for (const hit of matched)
			tally.hits.push({
				entry: list.entry,
				phrase: hit.source,
				file,
				line: no,
				text: line.trim().slice(0, 120),
			});
	}
}

/**
 * @param {{root: string, files: string[], mapRel: string, lists: PhraseList[]}} at
 * @returns {Tally}
 */
function scanFiles({ root, files, mapRel, lists }) {
	/** @type {Tally} */
	const tally = {
		hits: [],
		anchorNotes: [],
		pinNotes: [],
		wholeFileNotes: [],
		allowed: 0,
	};
	for (const file of files) {
		const lines = readTextLines(root, file);
		if (!lines) continue;
		const skip = mapSkipLine(file, lines, mapRel, { sectionB: true });
		for (const list of lists) scanList({ file, lines, skip }, list, tally);
	}
	return tally;
}

/**
 * @param {Ctx} ctx
 * @param {{hits: Tally["hits"], fileCount: number, allowed: number}} at
 */
function reportHits(ctx, { hits, fileCount, allowed }) {
	reportGroupedHits(ctx, hits, {
		keyOf: (h) => [h.entry, h.phrase],
		summary: (groups) =>
			`${hits.length} off-allowlist hit(s) on ${groups} retired ` +
			`phrase(s), over ${fileCount} tracked files (${allowed} hit(s) ` +
			"suppressed by an allowlist):\n",
		groupFinding: ({ entry, phrase }, count) => ({
			tag: "RETIRED",
			message: `§${entry}: "${phrase}" live in ${count} place(s)`,
			data: { entry, phrase, count },
			heading: `§${entry} · ${phrase}`,
		}),
		footer:
			"Each hit is a candidate, not a verdict: this list is noisy by design " +
			"(mantahostels#26), and an allowlist marked incomplete may be missing a " +
			"legitimate site; one saying it is complete was shown so by an " +
			"unblinded sweep (mantahostels#2373). Read the §B entry, " +
			"then either fix the line or add it to that entry's legitimate hits.",
	});
}

/**
 * @param {Ctx} ctx
 * @param {{entry: string, spans: string[]}[]} unscanned
 */
function sayUnscanned(ctx, unscanned) {
	if (unscanned.length === 0) return;
	ctx.say(
		"\nNot scanned — a literal left empty once its backticks go. Give each " +
			"a readable literal or a stem in doc-map-retired-vocabulary.json:",
	);
	for (const u of unscanned) {
		const shown = u.spans.slice(0, 4).join(" · ");
		const more = u.spans.length > 4 ? ` (+${u.spans.length - 4} more)` : "";
		ctx.say(`  §${u.entry}: ${shown}${more}`);
	}
}

runCheck({
	name: "retired-vocabulary",
	usage: "node check-retired-vocabulary.js [<doc-map.md>] [--data-dir <dir>]",
	valueFlags: ["--data-dir"],
	run(ctx) {
		const root = process.cwd();
		const mapPath = ctx.args[0] || "docs/doc-map.md";
		const mapRel = repoRelative(root, mapPath);

		const text = readMap(ctx, root, mapPath);

		const scope = scanScope(ctx, {
			text,
			mapPath,
			checker: "check-retired-vocabulary",
			root,
		});

		const dataDir = ctx.value("--data-dir", path.dirname(mapPath));
		const dataExempt = dataFileSelfExemption(root, dataDir);
		const files = scope.files.filter((f) => !dataExempt.has(f));
		const exemptCount = scope.exemptCount;

		const dataFile = path.join(dataDir, DATA_FILES.retiredVocabulary);
		const figures = parseEntries(text, FIGURE_ID);
		const vocabData = loadVocab(ctx, root, dataFile, figures.length === 0);

		assertDataIdsKnown(ctx, vocabData, figures, dataFile);

		assertEntriesCovered(ctx, { figures, vocabData, mapRel, dataFile });

		const { lists, unscanned } = buildLists(vocabData);

		const { hits, anchorNotes, pinNotes, wholeFileNotes, allowed } = scanFiles({
			root,
			files,
			mapRel,
			lists,
		});

		const phraseCount = lists.reduce((n, l) => n + l.patterns.length, 0);

		reportHits(ctx, { hits, fileCount: files.length, allowed });

		reportAnchors(ctx, anchorNotes);
		reportPins(ctx, pinNotes);
		reportWholeFile(ctx, wholeFileNotes);

		sayUnscanned(ctx, unscanned);

		return {
			okLine:
				"no retired phrase from §B is live off-allowlist — " +
				`${phraseCount} phrase(s) over ${lists.length} entries, scanned over ` +
				`${files.length} tracked files (${exemptCount} ` +
				`exempt by class, ${allowed} hit(s) allowlisted)`,
			noun: "off-allowlist retired-phrase hit(s)",
			count: hits.length,
			data: {
				hits,
				anchorNotes,
				pinNotes,
				wholeFileNotes,
				unscanned,
				allowed,
				lists: lists.map((l) => ({
					entry: l.entry,
					phrases: l.patterns.map((p) => p.source),
					allow: l.allow.map((a) => ({
						path: a.path,
						lines: a.lines,
						anchors: a.anchors.map((x) => x.text),
					})),
				})),
				files: files.length,
				exempt: exemptCount,
			},
		};
	},
});
