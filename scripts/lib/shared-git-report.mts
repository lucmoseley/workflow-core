import fs from "node:fs";
import { createRequire } from "node:module";
import type { PortEnv } from "./kit-context.js";
import { type Finding, restoreSharedGit } from "./shared-git-settings.mts";

const require = createRequire(import.meta.url);
// #8585
const { writeLatches }: typeof import("./guard-render.js") =
	require("./guard-render.js");
const { readGitDirs }: typeof import("./host-root.js") =
	require("./host-root.js");
const { agentKey, readLatch }: typeof import("./kit-context.js") =
	require("./kit-context.js");

const LATCH = "shared-git";
const BETWEEN_FAULTS = "\0";

function findCommonDir({ root, log }: PortEnv): string | null {
	const atRoot = readGitDirs(root)?.commonDir;
	if (atRoot) return atRoot;
	const { readRepoCommonDir }: typeof import("./git-file.js") =
		require("./git-file.js");
	const above = readRepoCommonDir(root);
	if (above && !above.common)
		log(
			`the shared git settings unread: ${above.top}/.git names no repository`,
		);
	return above?.common ?? null;
}

const buildStamp = ({ since, text }: Finding) => {
	const at = since && fs.statSync(since, { throwIfNoEntry: false })?.mtimeMs;
	return `${at ?? ""} ${text}`;
};

function takeUntold(env: PortEnv, standing: Finding[]): Finding[] {
	const { root, payload, log } = env;
	const key = agentKey(payload);
	if (standing.length === 0 || key === null) return standing;
	const told = readLatch(root, LATCH, key, log)?.split(BETWEEN_FAULTS) ?? [];
	const stamps = standing.map(buildStamp);
	writeLatches(env, [{ name: LATCH, text: stamps.join(BETWEEN_FAULTS) }]);
	return standing.filter((_, i) => !told.includes(stamps[i] ?? ""));
}

export function reportSharedGit(env: PortEnv): string {
	const common = findCommonDir(env);
	if (!common) return "";
	const found = restoreSharedGit(common, env.log);
	const fresh = [
		...found.filter((f) => !f.isStanding),
		...takeUntold(
			env,
			found.filter((f) => f.isStanding),
		),
	];
	if (fresh.length === 0) return "";
	return `THE SHARED REPOSITORY'S GIT SETTINGS WERE WRONG, read from ${common} before this command ran:\n${fresh.map((f) => `- ${f.text}`).join("\n")}`;
}
