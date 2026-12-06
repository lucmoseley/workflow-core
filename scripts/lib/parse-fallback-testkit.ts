import { shellQuoteAlways } from "./sh-quote.mts";
import type { FallbackPath } from "./shell-parse.js";

export type FallbackShape = FallbackPath | "here-string" | "heredoc";

const inNestedBacktick = (text: string) =>
	`echo \`a \\\`${text.replaceAll("\\", "\\\\\\\\").replaceAll("`", "\\\\\\`")}\\\` c\``;

const buildLineSplit = (command: string) =>
	`x="a\nb"; ${command}; echo "\ngit s"`;

const buildHereString = (script: string) =>
	`bash <<< ${shellQuoteAlways(script)}`;

const buildHeredoc = (script: string) => `bash <<'E'\n${script}\nE`;

export const buildFallbackShapes = (
	command: string,
): {
	shape: FallbackShape;
	path: FallbackPath;
	shaped: string;
	fed: string | null;
}[] => [
	{
		shape: "line-split",
		path: "line-split",
		shaped: buildLineSplit(command),
		fed: null,
	},
	{
		shape: "script-join",
		path: "script-join",
		shaped: `bash -c ${shellQuoteAlways(`git s\n${command}`)}`,
		fed: null,
	},
	{
		shape: "nested-backtick",
		path: "nested-backtick",
		shaped: inNestedBacktick(command),
		fed: null,
	},
	{
		shape: "here-string",
		path: "nested-backtick",
		shaped: buildHereString(inNestedBacktick(command)),
		fed: buildHereString(command),
	},
	{
		shape: "heredoc",
		path: "line-split",
		shaped: buildHeredoc(buildLineSplit(command)),
		fed: buildHeredoc(command),
	},
];
