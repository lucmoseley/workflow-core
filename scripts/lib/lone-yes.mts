import { splitQuestions } from "./round-marker.js";

const ASSENT = new Set(
	"yes y yep yeah sure ok okay accept accepted approve approved agree agreed go good do lgtm publish ship a".split(
		" ",
	),
);
const FILLER = new Set(
	"i you we it this that all the your to for ahead live looks please thanks thank option recommendation recommendations".split(
		" ",
	),
);
const SLASH_COMMAND = /^<(?:local-)?command-/;
const Q_NAME = /\bQ(\d+)\b/g;

export function isPlainYes(reply: string): boolean {
	if (/[?\d]/.test(reply)) return false;
	const words = reply.toLowerCase().match(/\p{L}+/gu) ?? [];
	return (
		words.some((w) => ASSENT.has(w)) &&
		words.every((w) => ASSENT.has(w) || FILLER.has(w))
	);
}

export function shownQuestions() {
	const asked = new Set<string>();
	const named = new Set<string>();
	return {
		show(text: string) {
			for (const { number } of splitQuestions(text)) asked.add(number);
			for (const [, number] of text.matchAll(Q_NAME))
				if (number) named.add(number);
		},
		answer(reply: string): string | null {
			if (SLASH_COMMAND.test(reply)) return null;
			const [only, ...others] = asked.size > 0 ? asked : named;
			asked.clear();
			named.clear();
			return only && others.length === 0 && isPlainYes(reply) ? only : null;
		},
	};
}
