import fs from "node:fs";
import path from "node:path";
import { shellQuote } from "./sh-quote.mts";

const PS_FAILING_SCRIPT =
	'#!/bin/sh\necho "ps: cannot read /proc" >&2\nexit 1\n';

const END = "PS_STUB_END";

export function writePsStub(
	dir: string,
	lines: string[],
	{
		name = "ps",
		fails = false,
		marker,
		argsOnly,
	}: {
		name?: string;
		fails?: boolean;
		marker?: string;
		argsOnly?: string[];
	} = {},
): string {
	if ([...lines, ...(argsOnly ?? [])].includes(END))
		throw new Error(`ps-stub: a line may not be the heredoc's ${END}`);
	const file = path.join(dir, name);
	const body = fails
		? PS_FAILING_SCRIPT
		: [
				"#!/bin/sh",
				...(marker ? [`touch ${shellQuote(marker)}`] : []),
				...(argsOnly
					? [
							'case "$*" in *rss=*) ;; *)',
							`cat <<'${END}'`,
							...argsOnly,
							END,
							"exit 0 ;;",
							"esac",
						]
					: []),
				`cat <<'${END}'`,
				...lines,
				END,
				"",
			].join("\n");
	fs.writeFileSync(file, body, { mode: 0o755 });
	return file;
}
