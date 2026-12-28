import path from "node:path";
import { dataOrNull, readJson } from "./file-read.js";
import { homeDir } from "./home-path.js";
import { findPin, isCoreHost } from "./plugin-state.js";
import { readAdopterCheckouts } from "./refill-repos.js";
import { readCutTime } from "./release-tags.js";
import { requireKey } from "./workflow-core-config.js";

export const CORE_REPO = "workflow-core";

export interface PluginRepo {
	repo: string;
	root: string;
	tracker: string;
}

export function readPluginRepos(coreRoot: string): PluginRepo[] {
	const adopters = readAdopterCheckouts(homeDir()).included.filter(
		(root) => !isCoreHost(root) && root !== coreRoot,
	);
	return [
		{ repo: CORE_REPO, root: coreRoot },
		...adopters.map((root) => ({ repo: path.basename(root), root })),
	].map((r) => ({ ...r, tracker: requireKey("tracker", { root: r.root }) }));
}

export function readPinnedReleaseTime(
	coreRoot: string,
	adopterRoot: string,
): number | null {
	const { ref } = findPin(
		dataOrNull(readJson(path.join(adopterRoot, ".claude", "settings.json"))),
		CORE_REPO,
	);
	const cutAt = ref === null ? 0 : readCutTime(coreRoot, ref);
	return cutAt === 0 ? null : cutAt * 1000;
}
