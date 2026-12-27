import { ID_SOURCE } from "./rulings-paths.mts";

const ANCHOR_PREFIX = "ruling:";
const CANDIDATE = /(?<![\w-])ruling:(R\d[\w-]*)/g;

export const anchorIdsIn = (line: string): string[] =>
	[...line.matchAll(CANDIDATE)].map((m) => m[1] ?? "");

export const withoutAnchors = (line: string): string =>
	line.replace(CANDIDATE, "");

const EMPTY_COMMENT = String.raw`(?:\{?/\*\*? ?\*/\}?|<!-- ?-->|//|#|--)`;
const TRAILING_COMMENT = new RegExp(` ?${EMPTY_COMMENT}$`);
const BARE_COMMENT = new RegExp(
	String.raw`^${EMPTY_COMMENT}*(?:\{?/\*\*?|\*|<!--)?(?:\*/\}?|-->)?$`,
);

export const withoutTrailingComment = (line: string): string =>
	line.replace(TRAILING_COMMENT, "");

export const isBareComment = (line: string): boolean =>
	BARE_COMMENT.test(withoutAnchors(line).replace(/\s+/g, ""));

export const isOwnLineAnchor = (line: string): boolean =>
	anchorIdsIn(line).length > 0 && isBareComment(line);

const ANCHOR_IDS = `${ANCHOR_PREFIX}${ID_SOURCE}(?:\\s+${ANCHOR_PREFIX}${ID_SOURCE})*`;

export const ANCHOR_COMMENT = new RegExp(`^${ANCHOR_IDS}$`);

export const ANCHOR_HTML_COMMENTS = new RegExp(
	`[ \\t]*<!--\\s*${ANCHOR_IDS}\\s*-->`,
	"g",
);

export const anchorFor = (id: string) => `${ANCHOR_PREFIX}${id}`;
