import { type QueueIssueDeps, queueIssueFiler } from "./queue-issue.js";
import { SURFACE_ANCHORS } from "./surface-anchors-file.mts";

export const FAILS_OPEN_TAG = "  GUARD-FAILS-OPEN  ";

export const NOW_PASS_AT = " now pass at ";

export interface FailsOpen {
	rel: string;
	said: string;
}

export function parseFailsOpen(lines: string[]): FailsOpen[] {
	return lines.flatMap((line) => {
		if (!line.startsWith(FAILS_OPEN_TAG)) return [];
		const text = line.slice(FAILS_OPEN_TAG.length);
		const cut = text.indexOf(": ");
		return cut > 0
			? [{ rel: text.slice(0, cut), said: text.slice(cut + 2) }]
			: [];
	});
}

const titleOf = (rel: string) =>
	`\`${rel}\` fails open: a census payload it refused at its anchor now passes`;

const FAILS_OPEN_LEAD = "**Fails open:** ";

const buildRecord = ({ rel, said }: FailsOpen, members: string[]) =>
	`${FAILS_OPEN_LEAD}\`${rel}\`: ${said}

Batch members: ${members.map((m) => `\`${m}\``).join(", ") || "none named"}.`;

const buildBody = (row: FailsOpen, members: string[]) => `## What to build

The queue lander's census replay (workflow-core#8179) found a payload \`${row.rel}\` refused at its census anchor now passing at the batch tip. The lander left its row in \`${SURFACE_ANCHORS}\` expired.

${buildRecord(row, members)}

## Acceptance criteria

- [ ] \`${row.rel}\` refuses each payload a **Fails open:** line here or in a comment names again, or its row is re-measured with a ruling that the guard is meant to pass it.
`;

const withoutTip = (line: string) =>
	line.replace(new RegExp(`${NOW_PASS_AT}[^ ]+:`), `${NOW_PASS_AT}a tip:`);

const failsOpenLinesOf = (text: string) =>
	text
		.split("\n")
		.filter((line) => line.startsWith(FAILS_OPEN_LEAD))
		.map((line) => withoutTip(line.trimEnd()));

export interface FailsOpenDeps extends QueueIssueDeps {
	readIssueTexts: (n: number) => string[];
	comment: (n: number, text: string) => void;
}

// workflow-core#8297
function recordOnOpen(
	{ readIssueTexts, comment }: FailsOpenDeps,
	n: number,
	record: string,
): string {
	const had = new Set(readIssueTexts(n).flatMap(failsOpenLinesOf));
	if (failsOpenLinesOf(record).every((line) => had.has(line)))
		return `#${n} is open and already names this.`;
	comment(n, record);
	return `#${n} is open, and this batch's payloads are commented on it.`;
}

export function censusFailsOpenFiler(
	deps: FailsOpenDeps,
): (found: FailsOpen[], members: string[]) => string[] {
	return (found, members) =>
		found.map(
			(row) =>
				queueIssueFiler({
					...deps,
					refresh: (n) => recordOnOpen(deps, n, buildRecord(row, members)),
				})(
					{
						title: titleOf(row.rel),
						standalone:
							"A guard failing open is its own defect, not one ticket's work.",
						noun: "fails-open ticket",
						origin: "found-in-passing",
						severe: "fails-open",
						subject: row.rel,
					},
					buildBody(row, members),
				).line,
		);
}
