const OOM_KILL_LINE = /^oom_kill (\d+)$/m;

/**
 * The `oom_kill` row of a cgroup's `memory.events`.
 *
 * @param {string} text
 * @returns {number}
 */
function oomKillsOf(text) {
	const m = OOM_KILL_LINE.exec(text);
	return m === null ? 0 : Number(m[1]);
}

module.exports = { oomKillsOf };
