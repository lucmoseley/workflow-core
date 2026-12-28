const { GIT_VALUED } = require("./git-options.js");

/**
 * @param {readonly unknown[]} words
 * @param {(option: string, at: number) => void} onOption
 * @returns {number}
 */
function stepGitOptions(words, onOption) {
	let at = 0;
	while (at < words.length) {
		const word = String(words[at]);
		if (!word.startsWith("-")) break;
		onOption?.(word, at);
		at += GIT_VALUED.has(word) ? 2 : 1;
	}
	return Math.min(at, words.length);
}

const GIT_READ_NAMES = "GIT_.*|HOME|XDG_CONFIG_HOME";
const GIT_READS = new RegExp(`^(${GIT_READ_NAMES})$`);

module.exports = { GIT_READ_NAMES, GIT_READS, stepGitOptions };
