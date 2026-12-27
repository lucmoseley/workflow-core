import { compareVersions, parseTag } from "./compare-versions.js";
import { cutAt } from "./cut-at.js";

export const TAG_RE = /^v\d+\.\d+\.\d+$/;

export const RENDERED_FROM = /\brendered from ([0-9a-f]{40})\b/;

export const buildReleaseMessage = (
	plugin: string,
	tag: string,
	source: string,
): string => `Release ${plugin} ${tag}, rendered from ${source}`;

const majorOf = (tag: string): number =>
	Number.parseInt(cutAt(tag.replace(/^v/, ""), ".")[0], 10);

export const isMajorBump = (tag: string, prior: string | null): boolean =>
	prior !== null && majorOf(tag) > majorOf(prior);

export const sortedReleaseTags = (tags: string[]): string[] =>
	tags
		.filter((t) => TAG_RE.test(t))
		.sort((a, b) => compareVersions(parseTag(a) ?? [], parseTag(b) ?? []));

export const newestTag = (tags: string[]): string | null =>
	sortedReleaseTags(tags).at(-1) ?? null;
