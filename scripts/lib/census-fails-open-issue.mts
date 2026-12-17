import { type QueueIssueDeps, queueIssueFiler } from "./queue-issue.js";
import { SURFACE_ANCHORS } from "./surface-anchors-file.mts";

export const FAILS_OPEN_TAG = "  GUARD-FAILS-OPEN  ";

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

const buildBody = (
	{ rel, said }: FailsOpen,
	members: string[],
) => `## What to build

The queue lander's census replay (#8179) found a payload \`${rel}\` refused at its census anchor now passing at the batch tip. The lander left its row in \`${SURFACE_ANCHORS}\` expired.

**Fails open:** \`${rel}\`: ${said}

Batch members: ${members.map((m) => `\`${m}\``).join(", ") || "none named"}.

## Acceptance criteria

- [ ] \`${rel}\` refuses each payload the **Fails open:** line names again, or its row is re-measured with a ruling that the guard is meant to pass it.
`;

export function censusFailsOpenFiler(
	deps: QueueIssueDeps,
): (found: FailsOpen[], members: string[]) => string[] {
	const file = queueIssueFiler({
		...deps,
		refresh: (n) =>
			`#${n} is open, its body naming the batch that first failed open.`,
	});
	return (found, members) =>
		found.map(
			(row) =>
				file(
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
