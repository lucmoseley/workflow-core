const { now } = require("./clock.js");

/**
 * @param {import("./check.js").Ctx} ctx
 * @param {number} fallbackDays
 * @returns {{ all: boolean, days: number, fromMs: number | null }}
 */
function sinceWindow(ctx, fallbackDays) {
	const all = ctx.has("--all");
	if (all && ctx.has("--since"))
		ctx.usageError("--since and --all contradict each other; pass one");
	const days = ctx.numberValue("--since", fallbackDays, "positive");
	return { all, days, fromMs: all ? null : now() - days * 86_400_000 };
}

module.exports = { sinceWindow };
