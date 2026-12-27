import { readSessionEntries } from "./arbiter-core.js";
import { repoRoot } from "./hook-block.js";
import { hostRoot } from "./host-root.js";

export function sessionRoot(sid: string): string {
	if (process.env.WFC_REPO_ROOT) return process.env.WFC_REPO_ROOT;
	const held = readSessionEntries("best-effort")?.find(
		({ entry }) => entry.sessionId === sid,
	);
	const cwd = held?.entry.cwd;
	return typeof cwd === "string" ? hostRoot(cwd) : repoRoot();
}
