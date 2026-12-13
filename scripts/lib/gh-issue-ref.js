const { literal } = require("./shell-words.js");
const { trimEndRun } = require("./trim-run.mts");

// Each `gh issue` subcommand's value-taking flags, as gh 2.95.0 lists them: https://cli.github.com/manual/gh_issue
const ISSUE_VALUE_FLAGS = {
	close: "-c --comment -r --reason --duplicate-of -R --repo",
	comment: "-b --body -F --body-file -R --repo",
	create:
		"-t --title -b --body -F --body-file -a --assignee -m --milestone -p --project " +
		"-T --template -l --label --blocked-by --blocking --parent --recover --type -R --repo",
	edit:
		"-t --title -b --body -F --body-file -m --milestone -R --repo " +
		"--add-assignee --remove-assignee --add-label --remove-label --add-project --remove-project " +
		"--add-blocked-by --remove-blocked-by --add-blocking --remove-blocking " +
		"--add-sub-issue --remove-sub-issue --parent --type",
};

/**
 * @param {string} word
 * @param {string[]} spans
 * @returns {{ number: string, repo: string } | null}
 */
function issueWord(word, spans) {
	const { text: raw, known } = literal(word, spans);
	if (!known) return null;
	let text = trimEndRun(raw, "\n").replace(/^#/, "");
	let repo = "";
	if (/\/(?:issues|pull)\//.test(text)) {
		const m = /(?<![^/])([^/]+)\/([^/]+)\/(?:issues|pull)\/([0-9]+)/.exec(text);
		if (!m) return null;
		repo = `${m[1]}/${m[2]}`;
		text = m[3] ?? "";
	}
	return /^[0-9]{1,9}$/.test(text) ? { number: text, repo } : null;
}

/** @param {string} text */
function repoOf(text) {
	const m = /(?<![^/:])([^/:]+)\/([^/]+)$/.exec(text.replace(/\.git$/, ""));
	return m ? `${m[1]}/${m[2]}` : "";
}

/** @param {{ session: string, env: Record<string, string | undefined> }} ctx */
const sessionOf = (ctx) =>
	ctx.session || require("./session-id.js").fromEnv(ctx.env);

module.exports = { ISSUE_VALUE_FLAGS, issueWord, repoOf, sessionOf };
