import type { CoreContext } from "./core-contract.js";
import type { Decision } from "./guard-entry.js";

interface Corpus {
	trackers: string[];
	ownMissing: boolean;
}
export interface SkillContext extends Pick<CoreContext, "told"> {
	log: (what: string, detail?: string) => void;
	ruleText: (id: string) => string;
	corpus: () => Corpus;
}

const RULE = "recurrence-checks";
const SKILL = "diagnosing-bugs";
const PREFIX =
	"Applies only if this fault, or one like it, was fixed or ticketed before; otherwise ignore.";
const KEY = "declare `corpus` in `.claude/workflow-core.json`";

function corpusText(ctx: SkillContext): string {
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

export const field = "skill";
export const noun = "skill call";

export function decide(skill: string, ctx: SkillContext): Decision | null {
	if (skill !== SKILL && !skill.endsWith(`:${SKILL}`)) return null;
	if (ctx.told(RULE)) return null;
	let text: string;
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
