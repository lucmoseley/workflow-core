import path from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { caught } from "./caught.js";
import { worktreeRoot } from "./host-root.js";
import { SCRATCH_DIR } from "./scratch-dir.js";
import { fromEnv as sessionFromEnv } from "./session-id.js";

export const describeNotRun = (what: string, why: string) =>
	`not run: ${what} — ${why}.`;

export function buildRefusalReport(name: string) {
	const kept: string[] = [];
	return {
		keep(text: string) {
			kept.push(text);
			return text;
		},
		save() {
			const session = sessionFromEnv()?.slice(0, 8) ?? "nosession";
			const rel = `${SCRATCH_DIR}${name}-refused-${process.pid}-${session}.txt`;
			try {
				writeFileAtomic(path.join(worktreeRoot(), rel), kept.join(""), {
					mkdir: true,
				});
			} catch (e) {
				return `this report could not be saved (${caught(e).message}).`;
			}
			return `every line above is saved in ${rel} — read it there rather than run this again.`;
		},
	};
}
