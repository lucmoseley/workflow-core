const { fallbackDeny } = require("./guard-verdict.js");
const { parseCommand, walkCommands } = require("./shell-parse.js");

/** @param {string[]} words */
function npmScript(words) {
	if (words[0] !== "npm") return null;
	return (words[1] === "run" ? words[2] : words[1]) ?? null;
}

/** @param {string[]} words */
function isSubject(words) {
	const script = npmScript(words);
	return (
		words[0] === "shellcheck" ||
		script === "check:sh:changed" ||
		script === "check:sh"
	);
}

/**
 * @param {string} command
 * @param {import("./kit-context.js").KitContext} ctx
 * @returns {import("./guard-entry.js").Decision | null}
 */
function decide(command, ctx) {
	let subject = false;
	let fullRun = false;
	const refused = walkCommands(
		parseCommand(command),
		({ words }) => {
			if (!isSubject(words)) return;
			subject = true;
			if (npmScript(words) === "check:sh") fullRun = true;
		},
		{ ...ctx, judged: ({ words }) => isSubject(words) },
	);
	if (refused !== null) return fallbackDeny(ctx, refused);
	if (!subject) return null;
	if (fullRun)
		return {
			injectRules: [
				"shellcheck-not-installed",
				"shellcheck-source-directive",
				"shellcheck-changed-scope",
			],
		};
	return {
		injectRules: ["shellcheck-not-installed", "shellcheck-source-directive"],
	};
}

module.exports = { field: "command", noun: "command", decide };
