/**
 * @param {string} command
 * @param {unknown} args
 * @returns {string[] | null}
 */
function hookArgv(command, args) {
	if (typeof args === "string") return args ? [command, args] : [command];
	return Array.isArray(args) ? [command, ...args.map(String)] : null;
}

module.exports = { hookArgv };
