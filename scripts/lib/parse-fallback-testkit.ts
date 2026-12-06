import { shellQuoteAlways } from "./sh-quote.mts";
import type { FallbackPath } from "./shell-parse.js";

const inNestedBacktick = (text: string) =>
	`echo \`a \\\`${text.replaceAll("\\", "\\\\\\\\").replaceAll("`", "\\\\\\`")}\\\` c\``;

const inLineSplit = (command: string) => `x="a\nb"; ${command}; echo "\ngit s"`;

export const buildFallbackShapes = (
	command: string,
): [string, FallbackPath, string][] => [
	["line-split", "line-split", inLineSplit(command)],
	[
		"here-string",
		"script-join",
		`bash <<< ${shellQuoteAlways(inLineSplit(command))}`,
	],
	[
		"script-join",
		"script-join",
		`bash -c ${shellQuoteAlways(`git s\n${command}`)}`,
	],
	["nested-backtick", "nested-backtick", inNestedBacktick(command)],
];
