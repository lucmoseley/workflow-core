const { isMachineWrittenPrompt } = require("./founder-typing.js");
const { splitFrontmatter } = require("./frontmatter.mts");
const { trimEndRun } = require("./trim-run.mts");

/**
 * @typedef {{ trackers: string[], ownMissing: boolean }} Corpus
 * @typedef {{
 *   log: (what: string, detail?: string) => void,
 *   ruleText: (id: string) => string,
 *   corpus: () => Corpus,
 *   skillFile: (name: string) => string | null,
 *   oweRuling: (prompt: string) => void,
 * }} WordingPorts
 * @typedef {import("./core-contract.js").CoreContext & WordingPorts} SkillContext
 * @typedef {WordingPorts} PromptContext
 * @typedef {{ label: string, families: string[], skill?: string,
 *   skillPrefix?: string, quietOn?: string, owes?: boolean,
 *   text: (ctx: WordingPorts) => string | null }} Pattern
 */

const REPITCH_SKILL = "wait-what";

/** @type {Record<string, Pattern>} */
const PATTERNS = {
	"recurrence-checks": {
		label: "recurrence checks",
		skill: "diagnosing-bugs",
		skillPrefix:
			"Applies only if this fault, or one like it, was fixed or ticketed before; otherwise ignore.",
		families: [
			"thought we(['’]d| had| have)? (already |just )?(fixed|solved|built|did|resolved|discussed|improved|wired|encoded)",
			"(second|third) time",
			"keeps? happening",
			"same (very dangerous )?mistake",
			"how many times",
			"i (swear i )?(previously|already) (asked|told|raised)",
			"going in circles",
			"still (seeing|approving|taking|failing|happening)",
		],
		text: recurrenceText,
	},
	repitch: {
		label: "re-pitch",
		quietOn: REPITCH_SKILL,
		families: [
			"simple and concise",
			"simpler",
			"simple (english|terms|language)",
			"concise (terms|language)",
			"no jargon",
			"plain (and simple )?english",
			"(response|answer|output|options?|questions?|wording|reply) (is|are) (still )?(very |incredibly |way |far )?(too[ -])?(confusing|unclear|long|long-?winded)",
			"not sure what you('|’)?re asking",
			"don('|’)?t understand (the question|what you('|’)?re asking)",
			"what are (we|you) (actually )?(deciding|asking)",
			"what (exactly )?(do you need|you want) (me|from me)",
			"explain (again|better|from here)",
			"you('|’)?re not making (any )?sense",
			"you('|’)?ve lost me",
			"expand the question",
			"still not explained",
		],
		text: repitchText,
	},
	reversal: {
		label: "ruling reversal",
		owes: true,
		families: [
			"(reverse|undo|scrap|overturn|overrule|withdraw) (that|this|my|the|your) (earlier |last |previous )?(ruling|decision|call|answer|choice)",
			"i(['’]ve| have)? changed my mind",
			"i take (that|it) back",
			"(ignore|forget|disregard) what i (said|ruled|decided)",
			"(no longer|not any more|not anymore) (want|need|require)",
			"go back on (that|my|the)",
			"instead of what i (said|ruled|decided|asked)",
		],
		text: reversalText,
	},
};

/** @type {[string, Pattern, RegExp][]} */
const PHRASED = Object.entries(PATTERNS).map(([name, p]) => [
	name,
	p,
	new RegExp(`(?:^|[^\\p{L}\\p{N}_])(?:${p.families.join("|")})`, "iu"),
]);

/**
 * @param {string} name
 */
const slash = (name) =>
	new RegExp(`^\\s*/(?:[a-z0-9-]+:)?${name}(?:\\s|$)`, "i");

/**
 * @param {WordingPorts} ctx
 */
function recurrenceText(ctx) {
	let text;
	try {
		text = ctx.ruleText("recurrence-checks");
	} catch {
		ctx.log(
			"recurrence-checks fragment unreadable — recurrence checks not injected",
		);
		return null;
	}
	const key = "declare `corpus` in `.claude/workflow-core.json`";
	let corpus;
	try {
		const { trackers, ownMissing } = ctx.corpus();
		const named = trackers.map((t) => `\`${t}\``).join(", ");
		if (!named) corpus = `none resolves here — ${key}`;
		else if (ownMissing)
			corpus = `${named}; this repo's own is missing — ${key}`;
		else corpus = named;
	} catch {
		ctx.log(
			"corpus route could not read the config — recurrence checks name no tracker",
		);
		corpus =
			"none: `.claude/workflow-core.json` does not read — fix it so `corpus` resolves";
	}
	return text.replace("@CORPUS@", () => corpus);
}

/**
 * @param {WordingPorts} ctx
 */
function repitchText(ctx) {
	const body = skillBody(ctx.skillFile(REPITCH_SKILL));
	if (!body) {
		ctx.log("wait-what skill file unreadable or empty — re-pitch not injected");
		return null;
	}
	return `The founder's message asks for a simpler re-pitch of your last reply (\`/${REPITCH_SKILL}\`, fired by their wording). Apply this before anything else:\n${body}`;
}

function reversalText() {
	const { scriptPath } = require("./script-path.js");
	const record = `node ${scriptPath("record-ruling.mts")} <n>`;
	return `The founder's message may reverse or change one of his earlier rulings (fired by its wording). Check the rulings register (\`.claude/rulings/register.jsonl\`) for the ruling it changes. If it changes one, record it now: \`${record} --reverses R<id>\` (or \`--supersedes R<id>\`) \`--words founder-prose --statement "<the new rule>" --verbatim "<his words>" --source "<where he said it>"\`. It is written pending: R<id> keeps binding until he confirms the change in a one-option round. If it changes no ruling, pay the owed entry: \`${record} --none "<why>"\`. The turn cannot end until one of the two is run.`;
}

/**
 * @param {string | null} file
 */
function skillBody(file) {
	if (file === null) return "";
	const fm = splitFrontmatter(file);
	if (fm.state !== "closed") return "";
	return trimEndRun(fm.body, "\n").trimStart();
}

/**
 * @param {[string, Pattern][]} patterns
 * @param {WordingPorts} ctx
 * @param {(text: string, p: Pattern) => string} shape
 */
function envelope(patterns, ctx, shape) {
	/** @type {string[]} */
	const texts = [];
	/** @type {string[]} */
	const told = [];
	for (const [name, p] of patterns) {
		const t = p.text(ctx);
		if (t === null) continue;
		texts.push(shape(t, p));
		told.push(name);
	}
	return { text: texts.join("\n\n"), told };
}

/**
 * @param {string} skill
 * @param {SkillContext} ctx
 * @returns {import("./guard-entry.js").Decision | null}
 */
function decide(skill, ctx) {
	const fresh = Object.entries(PATTERNS).filter(
		([name, p]) =>
			p.skill &&
			(skill === p.skill || skill.endsWith(`:${p.skill}`)) &&
			!ctx.told(name),
	);
	const { text, told } = envelope(fresh, ctx, (t, p) =>
		p.skillPrefix ? `${p.skillPrefix}\n${t}` : t,
	);
	if (!text) return null;
	return { injectRules: [], prelude: text, latchAfter: told[0] };
}

/**
 * @param {string} prompt
 * @param {PromptContext} ctx
 * @returns {{ context: string } | null}
 */
function decidePrompt(prompt, ctx) {
	if (isMachineWrittenPrompt(prompt)) return null;
	/** @type {[string, Pattern][]} */
	const matched = [];
	for (const [name, p, phrase] of PHRASED) {
		if (p.quietOn && slash(p.quietOn).test(prompt)) continue;
		if (
			phrase.test(prompt) ||
			(p.skill !== undefined && slash(p.skill).test(prompt))
		)
			matched.push([name, p]);
	}
	if (matched.some(([, p]) => p.owes)) ctx.oweRuling(prompt);
	const { text } = envelope(matched, ctx, (t) => t);
	return text ? { context: text } : null;
}

module.exports = {
	field: "skill",
	noun: "skill call",
	decide,
	decidePrompt,
};
