import type { SkillContext } from "./recurrence-checks.mts";
import { resolveCorpus } from "./workflow-core-config.js";

export function buildHostPorts({
	root,
}: {
	root: string;
}): Pick<SkillContext, "corpus"> {
	return { corpus: () => resolveCorpus({ root, quiet: true }) };
}
