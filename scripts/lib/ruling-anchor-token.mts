import { ID_SOURCE } from "./rulings-paths.mts";

const ANCHOR_PREFIX = "ruling:";
const CANDIDATE = /(?<![\w-])ruling:(R\d\S*?)(?=\s|-->|\*\/|$)/g;

export const anchorIdsIn = (line: string): string[] =>
	[...line.matchAll(CANDIDATE)].map((m) => m[1] ?? "");

export const ANCHOR_COMMENT = new RegExp(
	`^${ANCHOR_PREFIX}${ID_SOURCE}(?:\\s+${ANCHOR_PREFIX}${ID_SOURCE})*$`,
);

export const anchorFor = (id: string) => `${ANCHOR_PREFIX}${id}`;
