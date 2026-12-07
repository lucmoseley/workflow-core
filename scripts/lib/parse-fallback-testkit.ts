import { shellQuoteAlways } from "./sh-quote.mts";
import type { FallbackPath } from "./shell-parse.js";

type FallbackShape =
	| "line-split"
	| "here-string"
	| "dash-c"
	| "nested-backtick"
	| "here-string-backtick"
	| "heredoc";

const inNestedBacktick = (text: string) =>
	`echo \`a \\\`${text.replaceAll("\\", "\\\\\\\\").replaceAll("`", "\\\\\\`")}\\\` c\``;

const inLineSplit = (command: string) => `x="a\nb"; ${command}; echo "\ngit s"`;

const inHereString = (script: string) => `bash <<< ${shellQuoteAlways(script)}`;

const inHeredoc = (script: string) => `bash <<'E'\n${script}\nE`;

interface FallbackRow {
	shape: FallbackShape;
	path: FallbackPath;
	shaped: string;
}

interface StdinScriptRow extends FallbackRow {
	stdinScriptTwin: string;
}

export const buildFallbackShapes = (
	command: string,
): { outer: FallbackRow[]; stdinScript: StdinScriptRow[] } => ({
	outer: [
		{ shape: "line-split", path: "line-split", shaped: inLineSplit(command) },
		{
			shape: "here-string",
			path: "script-join",
			shaped: inHereString(inLineSplit(command)),
		},
		{
			shape: "dash-c",
			path: "script-join",
			shaped: `bash -c ${shellQuoteAlways(`git s\n${command}`)}`,
		},
		{
			shape: "nested-backtick",
			path: "nested-backtick",
			shaped: inNestedBacktick(command),
		},
	],
	stdinScript: [
		{
			shape: "here-string-backtick",
			path: "nested-backtick",
			shaped: inHereString(inNestedBacktick(command)),
			stdinScriptTwin: inHereString(command),
		},
		{
			shape: "heredoc",
			path: "line-split",
			shaped: inHeredoc(inLineSplit(command)),
			stdinScriptTwin: inHeredoc(command),
		},
	],
});
