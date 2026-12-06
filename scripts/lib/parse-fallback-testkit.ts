import { shellQuoteAlways } from "./sh-quote.mts";
import type { FallbackPath } from "./shell-parse.js";

const inNestedBacktick = (text: string) =>
	`echo \`a \\\`${text.replaceAll("\\", "\\\\\\\\").replaceAll("`", "\\\\\\`")}\\\` c\``;

export const buildFallbackShapes = (
	command: string,
): [FallbackPath, string][] => [
	["line-split", `x="a\nb"; ${command}; echo "\ngit s"`],
	["script-join", `bash -c ${shellQuoteAlways(`git s\n${command}`)}`],
	["nested-backtick", inNestedBacktick(command)],
];
