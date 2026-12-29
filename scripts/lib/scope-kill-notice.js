/**
 * @typedef {{ unit: string, kills: number }} Mark
 * @typedef {{
 *   scopeKills: () => Mark | null,
 *   tellMark: (names: string[],
 *     next: (seen: Mark | null) => Mark | null) => void,
 * }} ScopeKillPorts
 */

/**
 * @param {import("./kit-context.js").KitContext["key"]} key
 * @param {ScopeKillPorts & { log: (what: string) => void }} ports
 * @returns {string | null}
 */
function killNotice(key, { scopeKills, tellMark, log }) {
	const now = scopeKills();
	if (!now) return null;
	if (!key) {
		log("no session_id in payload — a scope kill went unsaid");
		return null;
	}
	let fresh = 0;
	// a subagent with no mark of its own starts from the parent's
	tellMark([`${key.sid}-${key.agent}`, `${key.sid}-main`], (seen) => {
		fresh = now.kills - (seen?.unit === now.unit ? seen.kills : 0);
		return fresh > 0 ? now : null;
	});
	if (fresh <= 0) return null;
	const { MEMORY_MAX_BYTES } = require("./session-scope.js");
	return `The kernel killed ${fresh} process(es) in this session's scope since you were last told: the scope hit its own ${MEMORY_MAX_BYTES / 1024 ** 3} GiB memory cap. A job you are running may be dead, or its output incomplete or wrong. List the victims: journalctl -k | grep 'oom_memcg=.*/${now.unit},'`;
}

/**
 * @param {unknown} _subject
 * @param {import("./kit-context.js").KitContext & ScopeKillPorts} ctx
 */
function decide(_subject, ctx) {
	const said = killNotice(ctx.key, ctx);
	return said ? { context: said } : null;
}

module.exports = {
	field: ["command", "file_path", "notebook_path", "url", "query"],
	noun: "scope kill notice",
	decide,
	killNotice,
};
