/**
 * @typedef {{ trackers: string[], ownMissing: boolean }} Corpus
 * @typedef {Pick<import("./core-contract.js").CoreContext, "told"> & {
 *   log: (what: string, detail?: string) => void,
 *   ruleText: (id: string) => string,
 *   corpus: () => Corpus,
 * }} SkillContext
 */

const RULE = "recurrence-checks";
const SKILL = "diagnosing-bugs";
const PREFIX =
	"Applies only if this fault, or one like it, was fixed or ticketed before; otherwise ignore.";
const KEY = "declare `corpus` in `.claude/workflow-core.json`";

/**
 * @param {SkillContext} ctx
 */
function corpusText(ctx) {
	try {
		const { trackers, ownMissing } = ctx.corpus();
		const named = trackers.map((t) => `\`${t}\``).join(", ");
		if (!named) return `none resolves here — ${KEY}`;
		return ownMissing ? `${named}; this repo's own is missing — ${KEY}` : named;
	} catch {
		ctx.log(
			"corpus route could not read the config — recurrence checks name no tracker",
		);
		return "none: `.claude/workflow-core.json` does not read — fix it so `corpus` resolves";
	}
}

/**
 * @param {string} skill
 * @param {SkillContext} ctx
 * @returns {import("./guard-entry.js").Decision | null}
 */
function decide(skill, ctx) {
	if (skill !== SKILL && !skill.endsWith(`:${SKILL}`)) return null;
	if (ctx.told(RULE)) return null;
	let text;
	try {
		text = ctx.ruleText(RULE);
	} catch {
		ctx.log(
			"recurrence-checks fragment unreadable — recurrence checks not injected",
		);
		return null;
	}
	const checks = text.replace("@CORPUS@", () => corpusText(ctx));
	return {
		injectRules: [],
		prelude: `${PREFIX}\n${checks}`,
		latchAfter: RULE,
	};
}

module.exports = {
	field: "skill",
	noun: "skill call",
	decide,
};
