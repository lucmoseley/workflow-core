import { buildLineRe } from "./marker-line.js";

const FELT_IN = buildLineRe("Felt in", "(\\S.*?)[ \\t]*$"); // ruling:R8637-5

export const buildFeltInLine = (repo: string): string => `**Felt in:** ${repo}`;

export const parseFeltIn = (body: string): string | null =>
	FELT_IN.exec(body)?.[1] ?? null;
