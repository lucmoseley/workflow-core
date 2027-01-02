import path from "node:path";
import { dataOrNull, readText } from "./file-read.js";
import { isNodeName, isPythonName, npxTargetAt } from "./launch-spellings.mts";
import { entryAt } from "./list-entry.mts";
import { procRoot } from "./proc-root.mts";
import { appendRetained, DAY_MS } from "./retained-jsonl.js";
import { unwrapArgv } from "./shell-parse.js";
import { interpreterProgram } from "./shell-words.js";
import {
	nodeScriptLaunch,
	packageScriptOf,
	unwrapCoverageRun,
} from "./suite-launch.js";

// guess, workflow-core#8575
const BROWSER_PEAK_RETAIN_MS = 30 * DAY_MS;

const SCRIPT_WORD = /\.(?:[cm]?[jt]s|py|sh)$/;

const PAGE_WORD = /:\/\/|\.html?$/;

const handedScript = (words: readonly string[], script: string): string => {
	if (!script.endsWith(".py")) return script; // ruling:R8702-1
	const scriptAt = words.findIndex((w) => path.basename(w) === script);
	if (scriptAt < 0) return script;
	for (const word of words.slice(scriptAt + 1)) {
		if (word.startsWith("-") || PAGE_WORD.test(word)) break;
		if (word.endsWith(".py")) return path.basename(word);
	}
	return script;
};

const scriptNameOf = (typed: string[]): string | undefined => {
	const words = unwrapCoverageRun(typed);
	const [program, ...rest] = words;
	if (program === undefined) return undefined;
	const npxAt = npxTargetAt(words);
	const tool = words[npxAt];
	if (tool !== undefined)
		return isNodeName(tool) || isPythonName(tool)
			? scriptNameOf(words.slice(npxAt))
			: path.basename(tool);
	const script =
		packageScriptOf(words)?.script ??
		nodeScriptLaunch(words)?.script ??
		interpreterProgram(path.basename(program), rest)?.module?.name ??
		words.find((w) => SCRIPT_WORD.test(w));
	return script === undefined ? undefined : path.basename(script);
};

export function checkNameOf(words: readonly string[]): string {
	const runs = unwrapArgv([...words]).map((r) => r.words);
	for (const run of runs) {
		const name = scriptNameOf(run);
		if (name !== undefined) return handedScript(run, name);
	}
	return path.basename(
		runs.flat()[0] ?? entryAt(words, 0, "the check's command"),
	);
}

export const recordBrowserPeak = (
	file: string | null,
	row: {
		at: string;
		session: string | null;
		check: string;
		peakMb: number;
		chargeMb: number;
		code: number;
		waitS: number;
		wallS: number;
		command: string;
	},
): boolean => appendRetained(file, { ...row }, BROWSER_PEAK_RETAIN_MS);

const BROWSER_COMM =
	/^(?:chrom(?:e|ium)|headless_shell|firefox|MiniBrowser|WPE|WebKit)/;

export const isBrowserPid = (pid: number): boolean =>
	BROWSER_COMM.test(
		dataOrNull(readText(path.join(procRoot(), String(pid), "comm"))) ?? "",
	);
