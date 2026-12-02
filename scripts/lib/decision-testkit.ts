import type { Decision } from "./guard-entry.js";

type Read = Decision | null | undefined;

export const denyOf = (d: Read) => (d && "deny" in d ? d.deny : undefined);
export const injectRulesOf = (d: Read) =>
	d && "injectRules" in d ? d.injectRules : undefined;
export const skipOf = (d: Read) =>
	d && "injectRules" in d ? d.skip : undefined;
export const preludeOf = (d: Read) =>
	d && "injectRules" in d ? d.prelude : undefined;
export const latchAfterOf = (d: Read) =>
	d && "injectRules" in d ? d.latchAfter : undefined;
export const latchWritesOf = (d: Read) =>
	d && "latchWrites" in d ? d.latchWrites : undefined;
export const contextOf = (d: Read) =>
	d && "context" in d ? d.context : undefined;
