import { shellQuoteAlways } from "./sh-quote.mts";
import type { FallbackPath } from "./shell-parse.js";

export type FallbackShape = FallbackPath | "here-string" | "heredoc";

export const STDIN_SHAPES: ReadonlySet<FallbackShape> = new Set([
	"here-string",
	"heredoc",
]);

const inNestedBacktick = (text: string) =>
	`echo \`a \\\`${text.replaceAll("\\", "\\\\\\\\").replaceAll("`", "\\\\\\`")}\\\` c\``;

const buildLineSplit = (command: string) =>
	`x="a\nb"; ${command}; echo "\ngit s"`;

export const buildHereString = (script: string) =>
	`bash <<< ${shellQuoteAlways(script)}`;

export const buildHeredoc = (script: string) => `bash <<'E'\n${script}\nE`;

export const buildFallbackShapes = (
	command: string,
): { shape: FallbackShape; path: FallbackPath; shaped: string }[] => [
	{ shape: "line-split", path: "line-split", shaped: buildLineSplit(command) },
	{
		shape: "script-join",
		path: "script-join",
		shaped: `bash -c ${shellQuoteAlways(`git s\n${command}`)}`,
	},
	{
		shape: "nested-backtick",
		path: "nested-backtick",
		shaped: inNestedBacktick(command),
	},
	{
		shape: "here-string",
		path: "nested-backtick",
		shaped: buildHereString(inNestedBacktick(command)),
	},
	{
		shape: "heredoc",
		path: "line-split",
		shaped: buildHeredoc(buildLineSplit(command)),
	},
];
