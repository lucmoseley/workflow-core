import type { CoreDecision } from "./core-contract.js";

export const denyOf = (d: CoreDecision | null | undefined) =>
	d && "deny" in d ? d.deny : undefined;
export const injectRulesOf = (d: CoreDecision | null | undefined) =>
	d && "injectRules" in d ? d.injectRules : undefined;
export const skipOf = (d: CoreDecision | null | undefined) =>
	d && "injectRules" in d ? d.skip : undefined;
export const preludeOf = (d: CoreDecision | null | undefined) =>
	d && "injectRules" in d ? d.prelude : undefined;
export const latchAfterOf = (d: CoreDecision | null | undefined) =>
	d && "injectRules" in d ? d.latchAfter : undefined;
export const latchWritesOf = (d: CoreDecision | null | undefined) =>
	d && "latchWrites" in d ? d.latchWrites : undefined;
export const contextOf = (d: CoreDecision | null | undefined) =>
	d && "context" in d ? d.context : undefined;
