import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { cgroupOf, oomKillsOf } from "./cgroup-files.mts";
import { readText } from "./file-read.js";
import { scratchDir } from "./guard-entry.js";
import { procRoot } from "./proc-root.mts";
import { requiredGroup } from "./regex-group.mts";
import type { Mark, ScopeKillPorts } from "./scope-kill-notice.mts";

const require = createRequire(import.meta.url);

const MARK_RE = /^(\S+) (\d+)$/;

export function buildHostPorts({
	log,
}: {
	log: (what: string) => void;
}): ScopeKillPorts {
	const readOr = (file: string): string | null => {
		const got = readText(file);
		if (got.state === "unreadable")
			log(
				`could not read ${file} — a scope kill notice may be wrong or unsaid`,
			);
		return got.state === "read" ? got.data : null;
	};
	const scopeKills = (): Mark | null => {
		const membership = readOr(path.join(procRoot(), "self", "cgroup"));
		const cgroup = membership === null ? null : cgroupOf(membership);
		if (cgroup === null) return null;
		const events = readOr(
			path.join(
				process.env.WFC_CGROUP_ROOT || "/sys/fs/cgroup",
				cgroup,
				"memory.events",
			),
		);
		const kills = events === null ? 0 : oomKillsOf(events);
		if (kills === 0 || !require("./session-scope.js").parseUnitOf(cgroup))
			return null;
		return { unit: path.basename(cgroup), kills };
	};
	const markIn = (file: string): Mark | null => {
		const m = MARK_RE.exec(readOr(file) ?? "");
		return m
			? {
					unit: requiredGroup(m, 1, MARK_RE),
					kills: Number(requiredGroup(m, 2, MARK_RE)),
				}
			: null;
	};
	return {
		scopeKills,
		tellMark: (names, next) => {
			const dir = scratchDir(process.env, "scope-kills");
			const own = path.join(dir, names[0]);
			const { writeFileAtomic } = require("./atomic-write.js");
			const { ignoreFailure } = require("./caught.js");
			const { SWEEP_AGE_MS, sweepFiles, withDirLock } =
				require("./dir-lock.js");
			let asked = false;
			try {
				fs.mkdirSync(dir, { recursive: true });
				withDirLock(`${own}.dlock`, () => {
					const now = new Date();
					ignoreFailure(() => fs.utimesSync(own, now, now));
					let seen: Mark | null = null;
					for (const name of names) {
						seen = markIn(path.join(dir, name));
						if (seen) break;
					}
					asked = true;
					const mark = next(seen);
					if (mark) writeFileAtomic(own, `${mark.unit} ${mark.kills}`);
				});
			} catch {
				log(`could not keep ${own} — a scope kill notice may repeat`);
				if (!asked) next(null);
			}
			ignoreFailure(() => sweepFiles(dir, SWEEP_AGE_MS));
		},
	};
}
