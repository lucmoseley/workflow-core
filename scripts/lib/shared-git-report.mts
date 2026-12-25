import fs from "node:fs";
import { writeLatches } from "./guard-render.js";
import { readGitDirs } from "./host-root.js";
import { agentKey, type PortEnv, readLatch } from "./kit-context.js";
import { type Finding, restoreSharedGit } from "./shared-git-settings.mts";

const latchName = (name: string) => `shared-git.${name}`;

const buildLatch = ({ file, text }: Finding) => {
	const written = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs;
	return `${written} ${text}`;
};

export function reportSharedGit(env: PortEnv): string {
	const { root, payload, log } = env;
	const common = readGitDirs(root)?.commonDir;
	if (!common) return "";
	const key = agentKey(payload);
	const fresh = restoreSharedGit(common, log).filter(
		(f) =>
			!f.isStanding ||
			key === null ||
			readLatch(root, latchName(f.name), key, log) !== buildLatch(f),
	);
	if (fresh.length === 0) return "";
	writeLatches(
		env,
		fresh
			.filter((f) => f.isStanding)
			.map((f) => ({ name: latchName(f.name), text: buildLatch(f) })),
	);
	return `THE SHARED REPOSITORY'S GIT SETTINGS WERE WRONG, read from ${common} before this command ran:\n${fresh.map((f) => `- ${f.text}`).join("\n")}`;
}
