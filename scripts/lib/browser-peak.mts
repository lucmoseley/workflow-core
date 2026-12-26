import path from "node:path";
import { dataOrNull, readText } from "./file-read.js";
import { entryAt } from "./list-entry.mts";
import { procRoot } from "./proc-root.mts";
import { appendRetained, DAY_MS } from "./retained-jsonl.js";
import { unwrapArgv } from "./shell-parse.js";
import { nodeScriptLaunch, packageScriptOf } from "./suite-launch.js";

// guess, #8575
const BROWSER_PEAK_RETAIN_MS = 30 * DAY_MS;

const SCRIPT_WORD = /\.(?:[cm]?[jt]s|py|sh)$/;

const scriptNameOf = (words: string[]): string | undefined => {
	const script =
		packageScriptOf(words)?.script ??
		nodeScriptLaunch(words)?.script ??
		(path.basename(words[0] ?? "") === "npx"
			? words.slice(1).find((w) => !w.startsWith("-"))
			: words.find((w) => SCRIPT_WORD.test(w)));
	return script === undefined ? undefined : path.basename(script);
};

export function checkNameOf(words: readonly string[]): string {
	const runs = unwrapArgv([...words]).map((r) => r.words);
	for (const run of runs) {
		const name = scriptNameOf(run);
		if (name !== undefined) return name;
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
