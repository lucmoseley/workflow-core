import { GIT_VALUED } from "./git-options.js";

export function stepGitOptions(
	words: readonly unknown[],
	onOption: (option: string, at: number) => void,
): number {
	let at = 0;
	while (at < words.length) {
		const word = String(words[at]);
		if (!word.startsWith("-")) break;
		onOption(word, at);
		at += GIT_VALUED.has(word) ? 2 : 1;
	}
	return Math.min(at, words.length);
}

export const GIT_READ_NAMES = "GIT_.*|HOME|XDG_CONFIG_HOME";
export const GIT_READS = new RegExp(`^(${GIT_READ_NAMES})$`);
