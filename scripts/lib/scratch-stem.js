const crypto = require("node:crypto");
const { reviewSuffix } = require("./review-suffix.js");

const TAG_LENGTH = 6;
const TAG_RE = new RegExp(`^-[0-9a-f]{${TAG_LENGTH}}$`);
const STEM_MARK = "Scratch stem: `";

/**
 * @param {string} session
 * @param {string} [tag]
 * @returns {string | null}
 */
function scratchStem(
	session,
	tag = crypto.randomBytes(TAG_LENGTH / 2).toString("hex"),
) {
	if (!session) return null;
	return `${reviewSuffix(session).slice(1)}-${tag}`;
}

/** @param {string} stem */
const stemLine = (stem) =>
	`${STEM_MARK}${stem}\`. End every scratch file name you choose in \`-${stem}\` before the extension — \`notes-${stem}.md\` — whatever writes it: Write, a shell redirect, a script. Every agent your dispatching session runs shares its session id, so its \`-${stem.slice(0, -TAG_LENGTH - 1)}\` ending is not yours alone: a parallel agent's write under it destroys yours (#7432).`;

/**
 * @param {string} prompt
 * @param {string} stem
 * @returns {string}
 */
function withStem(prompt, stem) {
	if (prompt.includes(STEM_MARK)) return prompt;
	return `${prompt.trimEnd()}\n\n${stemLine(stem)}\n`;
}

/**
 * @param {string} name
 * @param {string} session
 * @returns {boolean}
 */
function endsInStem(name, session) {
	const suffix = reviewSuffix(session);
	if (name.endsWith(suffix)) return true;
	const at = name.lastIndexOf(suffix);
	return at > 0 && TAG_RE.test(name.slice(at + suffix.length));
}

module.exports = { endsInStem, scratchStem, withStem };
