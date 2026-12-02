#!/usr/bin/env node

const { buildActionsApi, missingActionsVars } = require("./lib/actions-api.js");
const { runAlarm } = require("./lib/queue-wait-alarm.js");

/** @returns {Promise<number>} */
const main = () => {
	const say = (/** @type {string} */ line) => process.stdout.write(`${line}\n`);
	const missing = missingActionsVars(process.env);
	if (missing.length > 0) {
		say(
			`::error title=Check broken, not a stall::Needs ${missing.join(", ")} in the environment.`,
		);
		return Promise.resolve(2);
	}
	const api = buildActionsApi(process.env);
	return runAlarm({
		get: (p) => api.get(`/repos/${process.env.GITHUB_REPOSITORY}${p}`),
		now: Date.now(),
		say,
	});
};

if (require.main === module)
	main().then(
		(code) => {
			process.exitCode = code;
		},
		(e) => {
			process.stderr.write(`queue-wait-alarm: ${e}\n`);
			process.exitCode = 2;
		},
	);

module.exports = { main };
