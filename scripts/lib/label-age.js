const { asObject, objectsOrThrow } = require("./json-shape.mts");

/**
 * @typedef {{event?: string, label?: {name?: string}, created_at: string,
 *   actor?: {login?: string} | null}} TimelineEvent
 * @typedef {{ok: boolean, events?: TimelineEvent[], error?: string}} Timeline
 */

/**
 * @param {unknown} rows
 * @returns {TimelineEvent[]}
 */
const parseTimelineEvents = (rows) =>
	objectsOrThrow(rows, "the issue's timeline").flatMap((e) => {
		if (typeof e.created_at !== "string") return [];
		const label = asObject(e.label);
		const actor = asObject(e.actor);
		const labelName = label?.name;
		const login = actor?.login;
		return [
			{
				created_at: e.created_at,
				event: typeof e.event === "string" ? e.event : undefined,
				label: label
					? { name: typeof labelName === "string" ? labelName : undefined }
					: undefined,
				actor: actor
					? { login: typeof login === "string" ? login : undefined }
					: null,
			},
		];
	});

/**
 * @param {Timeline} timeline
 * @param {string} name
 * @param {number} now
 * @returns {{unknown: true, unrecorded: boolean, error: string | undefined}|{unknown?: false, ageDays: number, appliedAt: string, appliedBy: string}}
 */
function labelAge(timeline, name, now) {
	if (!timeline.ok)
		return { unknown: true, unrecorded: false, error: timeline.error };
	const applied =
		(timeline.events ?? [])
			.filter((e) => e.event === "labeled" && e.label && e.label.name === name)
			.sort(
				(a, b) =>
					new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
			)[0] || null;
	if (!applied)
		return {
			unknown: true,
			unrecorded: true,
			error: "no `labeled` event on the timeline",
		};
	return {
		ageDays: (now - new Date(applied.created_at).getTime()) / 864e5,
		appliedAt: applied.created_at,
		appliedBy: applied.actor?.login || "unknown",
	};
}

module.exports = { labelAge, parseTimelineEvents };
