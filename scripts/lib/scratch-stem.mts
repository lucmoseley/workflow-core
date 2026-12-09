import crypto from "node:crypto";
import { reviewSuffix } from "./review-suffix.js";

// guess (#7432): 16^6 tags make a clash between two of one session's dispatches 1 in ~16.8 million
const TAG_LENGTH = 6;
const TAG_RE = new RegExp(`^-[0-9a-f]{${TAG_LENGTH}}$`);
const STEM_LINE_RE = /^Scratch stem: `[^`\n]*`\..*$\n?/gm;

export function scratchStem(
	session: string,
	tag = crypto.randomBytes(TAG_LENGTH / 2).toString("hex"),
): string | null {
	if (!session) return null;
	return `${reviewSuffix(session).slice(1)}-${tag}`;
}

const buildStemLine = (stem: string, paths: (text: string) => string) =>
	paths(
		`Scratch stem: \`${stem}\`. End every scratch file name you choose in \`-${stem}\` before the extension — \`notes-${stem}.md\` — whatever writes it: Write, a shell redirect, a script (\`docs/agents/rules/job-dir-scratch.txt\`).`,
	);

export function withStem(
	prompt: string,
	stem: string,
	paths = (text: string) => text,
): string {
	const copied = prompt.replace(STEM_LINE_RE, "");
	return `${copied.trimEnd()}\n\n${buildStemLine(stem, paths)}\n`;
}

export function hasStemEnding(name: string, session: string): boolean {
	const suffix = reviewSuffix(session);
	if (name.endsWith(suffix)) return true;
	const at = name.lastIndexOf(suffix);
	return at > 0 && TAG_RE.test(name.slice(at + suffix.length));
}
