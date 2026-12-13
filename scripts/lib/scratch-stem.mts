import crypto from "node:crypto";
import { requiredGroup } from "./regex-group.mts";
import { reviewSuffix } from "./review-suffix.js";

// guess (workflow-core#7432): 16^6 tags make a clash between two of one session's dispatches 1 in ~16.8 million
const TAG_LENGTH = 6;
const TAG_RE = new RegExp(`^-[0-9a-f]{${TAG_LENGTH}}$`);
const STEM_LINE_RE = /^Scratch stem: `([^`\n]*)`\./gm;

export function scratchStem(
	session: string,
	tag = crypto.randomBytes(TAG_LENGTH / 2).toString("hex"),
): string | null {
	if (!session) return null;
	return `${reviewSuffix(session).slice(1)}-${tag}`;
}

export const stemLine = (stem: string, paths: (text: string) => string) =>
	paths(
		`Scratch stem: \`${stem}\`. End every scratch file name you choose in \`-${stem}\` before the extension — \`notes-${stem}.md\` — whatever writes it: Write, a shell redirect, a script (\`docs/agents/rules/job-dir-scratch.txt\`).`,
	);

export function namedStem(prompt: string, session: string): string | null {
	if (!session) return null;
	const own = reviewSuffix(session).slice(1);
	const [m, ...more] = prompt.matchAll(STEM_LINE_RE);
	if (!m || more.length > 0) return null;
	const stem = requiredGroup(m, 1, STEM_LINE_RE);
	return stem.startsWith(own) && TAG_RE.test(stem.slice(own.length))
		? stem
		: null;
}

export const carriesStemLine = (prompt: string) =>
	/^Scratch stem: `/m.test(prompt);

export function hasStemEnding(name: string, session: string): boolean {
	const suffix = reviewSuffix(session);
	if (name.endsWith(suffix)) return true;
	const at = name.lastIndexOf(suffix);
	return at > 0 && TAG_RE.test(name.slice(at + suffix.length));
}
