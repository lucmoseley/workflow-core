const fs = require("node:fs");
const path = require("node:path");
const { readText } = require("./file-read.js");
const { scratchDir } = require("./guard-entry.js");
const { oomKillsOf } = require("./oom-kills.js");

// guess, two days outlasts any working session seen, #1784
const SWEEP_AGE_MS = 2 * 24 * 60 * 60 * 1000;

const MARK_RE = /^(\S+) (\d+)$/;

/** @param {string} file */
function readOr(file) {
	const got = readText(file);
	return got.state === "read" ? got.data : null;
}

/** @returns {import("./scope-kill-notice.js").Mark | null} */
function scopeKills() {
	const cgroup = readOr(
		path.join(process.env.WFC_PROC || "/proc", "self", "cgroup"),
	)
		?.trim()
		.replace(/^0::/, "");
	if (!cgroup) return null;
	const events = readOr(
		path.join(
			process.env.WFC_CGROUP_ROOT || "/sys/fs/cgroup",
			cgroup,
			"memory.events",
		),
	);
	const kills = events === null ? 0 : oomKillsOf(events);
	// the unit is checked only after a kill, so an ordinary call never loads the scope module
	if (kills === 0 || !require("./session-scope.js").parseUnitOf(cgroup))
		return null;
	return { unit: path.basename(cgroup), kills };
}

/**
 * @param {{ log: (what: string) => void }} env
 * @returns {import("./scope-kill-notice.js").ScopeKillPorts}
 */
function buildHostPorts({ log }) {
	return {
		scopeKills,
		tellMark: (names, next) => {
			const dir = scratchDir(process.env, "scope-kills");
			const [own] = names.map((name) => path.join(dir, name));
			if (!own) return;
			const { writeFileAtomic } = require("./atomic-write.js");
			const { sweepFiles, withDirLock } = require("./dir-lock.js");
			try {
				fs.mkdirSync(dir, { recursive: true });
				withDirLock(`${own}.dlock`, () => {
					let seen = null;
					for (const name of names) {
						const m = MARK_RE.exec(readOr(path.join(dir, name)) ?? "");
						if (!m?.[1]) continue;
						seen = { unit: m[1], kills: Number(m[2]) };
						break;
					}
					const mark = next(seen);
					if (mark) writeFileAtomic(own, `${mark.unit} ${mark.kills}`);
				});
			} catch {
				log(`could not keep ${own} — a scope kill notice may repeat`);
			}
			require("./caught.js").ignoreFailure(() => sweepFiles(dir, SWEEP_AGE_MS));
		},
	};
}

module.exports = { buildHostPorts };
