import type { Decision } from "./guard-entry.js";

export const denyOf = (d: Decision | null | undefined) =>
	d && "deny" in d ? d.deny : undefined;
export const injectRulesOf = (d: Decision | null | undefined) =>
	d && "injectRules" in d ? d.injectRules : undefined;
export const skipOf = (d: Decision | null | undefined) =>
	d && "injectRules" in d ? d.skip : undefined;
export const preludeOf = (d: Decision | null | undefined) =>
	d && "injectRules" in d ? d.prelude : undefined;
export const latchAfterOf = (d: Decision | null | undefined) =>
	d && "injectRules" in d ? d.latchAfter : undefined;
export const latchWritesOf = (d: Decision | null | undefined) =>
	d && "latchWrites" in d ? d.latchWrites : undefined;
export const contextOf = (d: Decision | null | undefined) =>
	d && "context" in d ? d.context : undefined;
