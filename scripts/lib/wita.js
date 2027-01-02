const WITA_OFFSET_MS = 8 * 3_600_000;

function witaDay(at = Date.now()) {
	const shifted = new Date(at + WITA_OFFSET_MS);
	return Date.UTC(
		shifted.getUTCFullYear(),
		shifted.getUTCMonth(),
		shifted.getUTCDate(),
	);
}

/**
 * @param {number} day
 * @param {number} [at]
 */
function calendarDaysSince(day, at = Date.now()) {
	return (witaDay(at) - day) / 86_400_000;
}

/** @param {number} day @returns {number} */
const witaDayStart = (day) => day - WITA_OFFSET_MS;

/** @param {number} at */
const isoMinute = (at) =>
	new Date(at).toISOString().replace(/(?::00)?\.\d{3}Z$/, "");

/** @param {number} at */
const momentText = (at) =>
	`${isoMinute(at)}Z (${isoMinute(at + WITA_OFFSET_MS).replace("T", " ")} Bali time)`;

module.exports = { witaDay, witaDayStart, calendarDaysSince, momentText };
