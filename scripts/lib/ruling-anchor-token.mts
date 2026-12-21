import { ID_SOURCE } from "./rulings-paths.mts";

const ANCHOR_PREFIX = "ruling:";
const CANDIDATE = /(?<![\w-])ruling:(R\d[\w-]*)/g;

export const anchorIdsIn = (line: string): string[] =>
	[...line.matchAll(CANDIDATE)].map((m) => m[1] ?? "");

export const withoutAnchors = (line: string): string =>
	line.replace(CANDIDATE, "");

const ANCHOR_IDS = `${ANCHOR_PREFIX}${ID_SOURCE}(?:\\s+${ANCHOR_PREFIX}${ID_SOURCE})*`;

export const ANCHOR_COMMENT = new RegExp(`^${ANCHOR_IDS}$`);

export const ANCHOR_HTML_COMMENTS = new RegExp(
	`[ \\t]*<!--\\s*${ANCHOR_IDS}\\s*-->`,
	"g",
);

export const anchorFor = (id: string) => `${ANCHOR_PREFIX}${id}`;
