import fs from "node:fs";
import path from "node:path";
import { dataOrNull, readText } from "./file-read.js";
import { type GitCeiling, NO_CEILING } from "./git-ceiling.js";

const TREE_CALL = /^git (init|checkout|clean)/;

export function watchReplays(dirOf: () => string) {
	const asked: string[] = [];
	const ranFile = () => path.join(dirOf(), ".git", "ran");
	const ceiling: GitCeiling = {
		git: (args, opts, what) => {
			asked.push(what);
			return NO_CEILING.git(args, opts, what);
		},
		msLeft: NO_CEILING.msLeft,
	};
	return {
		ceiling,
		ranFile,
		takeRuns: (): string[] => {
			const ran = dataOrNull(readText(ranFile())) ?? "";
			fs.rmSync(ranFile(), { force: true });
			return ran.split("\n").filter(Boolean);
		},
		takeTreeCalls: (): string[] =>
			asked.splice(0).filter((what) => TREE_CALL.test(what)),
		storeDir: (name: string) =>
			path.join(dirOf(), ".git", "workflow-core", name),
	};
}
