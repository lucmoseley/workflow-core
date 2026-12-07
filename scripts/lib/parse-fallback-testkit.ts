import { shellQuoteAlways } from "./sh-quote.mts";
import type { FallbackPath } from "./shell-parse.js";

export type FallbackShape =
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

export const buildFallbackShapes = (
	command: string,
): {
	shape: FallbackShape;
	path: FallbackPath;
	shaped: string;
	stdinScriptTwin: string | null;
}[] => [
	{
		shape: "line-split",
		path: "line-split",
		shaped: inLineSplit(command),
		stdinScriptTwin: null,
	},
	{
		shape: "here-string",
		path: "script-join",
		shaped: inHereString(inLineSplit(command)),
		stdinScriptTwin: null,
	},
	{
		shape: "dash-c",
		path: "script-join",
		shaped: `bash -c ${shellQuoteAlways(`git s\n${command}`)}`,
		stdinScriptTwin: null,
	},
	{
		shape: "nested-backtick",
		path: "nested-backtick",
		shaped: inNestedBacktick(command),
		stdinScriptTwin: null,
	},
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
];

export const splitFallbackShapes = (command: string) => {
	const shapes = buildFallbackShapes(command);
	return {
		read: shapes.filter(({ stdinScriptTwin }) => stdinScriptTwin === null),
		stdinFed: shapes.flatMap(({ stdinScriptTwin, ...shape }) =>
			stdinScriptTwin === null ? [] : [{ ...shape, stdinScriptTwin }],
		),
	};
};
