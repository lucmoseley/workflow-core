const { queueIssueFiler } = require("./queue-issue.js");
const { SURFACE_ANCHORS } = require("./surface-anchors-file.mts");

const TAG = "  GUARD-FAILS-OPEN  ";

/** @typedef {{ rel: string, said: string }} FailsOpen */

/**
 * @param {string[]} lines
 * @returns {FailsOpen[]}
 */
function readFailsOpen(lines) {
	return lines.flatMap((line) => {
		if (!line.startsWith(TAG)) return [];
		const text = line.slice(TAG.length);
		const cut = text.indexOf(": ");
		return cut > 0
			? [{ rel: text.slice(0, cut), said: text.slice(cut + 2) }]
			: [];
	});
}

/** @param {string} rel */
const titleOf = (rel) =>
	`\`${rel}\` fails open: a census payload it refused at its anchor now passes`;

/**
 * @param {FailsOpen} found
 * @param {string[]} members
 */
const buildBody = ({ rel, said }, members) => `## What to build

The queue lander's census replay (#8179) found a payload \`${rel}\` refused at its census anchor now passing at the batch tip, so the guard lets through what it used to stop. The lander left its row in \`${SURFACE_ANCHORS}\` expired.

**Fails open:** \`${rel}\`: ${said}

Batch members: ${members.map((m) => `\`${m}\``).join(", ") || "none named"}.

## Acceptance criteria

- [ ] \`${rel}\` refuses each payload above again, or its row is re-measured with a ruling that the guard is meant to pass it.
`;

/**
 * @param {import("./queue-issue.js").QueueIssueDeps} deps
 * @returns {(found: FailsOpen[], members: string[]) => string[]}
 */
function censusFailsOpenFiler(deps) {
	const file = queueIssueFiler(deps);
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

module.exports = { censusFailsOpenFiler, readFailsOpen };
