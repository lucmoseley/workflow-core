const fs = require("node:fs");
const path = require("node:path");
const { readJsonl } = require("./jsonl.js");
const { isBudgetSpent } = require("./overflow-budget-core.js");
const { refillPath } = require("./refill-dir.js");
const { asObject } = require("./json-shape.mts");

/**
 * @typedef {import("./refill-seats.js").OverflowSeat} OverflowSeat
 * @typedef {import("./overflow-budget-core.js").Credit} Credit
 * @typedef {import("./overflow-budget-core.js").ConsoleReading} ConsoleReading
 * @typedef {{reading: ConsoleReading|null, lastAttemptAt: number|null,
 *   failure: string|null}} ConsoleLog
 */

// guess, workflow-core#4061
const READ_EVERY_MS = 24 * 3600 * 1000;

const NOT_CONNECTED =
	"the Chrome extension did not connect to the seat's Chrome profile";

const CONSOLE_SCHEMA = {
	type: "object",
	properties: {
		page: { enum: ["billing", "sign-in", "no-browser", "other"] },
		signedInAs: { type: ["string", "null"] },
		credits: {
			type: "array",
			items: {
				type: "object",
				properties: {
					remainingUsd: { type: "number" },
					grantUsd: { type: "number" },
					grantedOn: { type: "string" },
					expiresOn: { type: "string" },
				},
				required: ["remainingUsd", "grantUsd", "grantedOn", "expiresOn"],
				additionalProperties: false,
			},
		},
	},
	required: ["page", "signedInAs", "credits"],
	additionalProperties: false,
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** @param {unknown} v */
function isCalendarDate(v) {
	if (typeof v !== "string" || !DATE.test(v)) return false;
	const ms = Date.parse(`${v}T00:00:00Z`);
	return !Number.isNaN(ms) && new Date(ms).toISOString().startsWith(v);
}

/**
 * @param {unknown} v
 * @returns {v is Credit}
 */
function isCredit(v) {
	if (typeof v !== "object" || v === null) return false;
	const { remainingUsd, grantUsd, grantedOn, expiresOn } =
		/** @type {Record<string, unknown>} */ (v);
	return (
		typeof remainingUsd === "number" &&
		typeof grantUsd === "number" &&
		remainingUsd >= 0 &&
		remainingUsd <= grantUsd &&
		isCalendarDate(grantedOn) &&
		isCalendarDate(expiresOn) &&
		/** @type {string} */ (grantedOn) <= /** @type {string} */ (expiresOn)
	);
}

/**
 * @param {string} stdout
 * @param {string|null} account
 * @returns {{credits: Credit[]}|{why: string}}
 */
function parseConsoleRead(stdout, account) {
	const outer = parseObject(stdout);
	if (outer?.subtype !== "success")
		return { why: "the Chrome child gave no finished result" };
	const page = asObject(outer.structured_output);
	if (!page) return { why: "the Chrome child's result holds no report" };
	if (page.page === "sign-in")
		return { why: "the Console asked for a sign-in" };
	if (page.page === "no-browser") return { why: NOT_CONNECTED };
	if (page.page !== "billing")
		return { why: "the Chrome child did not reach the Billing page" };
	if (account === null) return { why: "the plan seat names no account" };
	if (
		typeof page.signedInAs !== "string" ||
		page.signedInAs.toLowerCase() !== account.toLowerCase()
	)
		return { why: "the Console is signed in to another account" };
	if (!Array.isArray(page.credits) || !page.credits.every(isCredit))
		return { why: "the Promotional credits rows do not parse" };
	return {
		credits: page.credits.map(
			({ remainingUsd, grantUsd, grantedOn, expiresOn }) => ({
				remainingUsd,
				grantUsd,
				grantedOn,
				expiresOn,
			}),
		),
	};
}

/** @param {string} stdout */
function readChildWords(stdout) {
	const said = parseObject(stdout)?.result;
	return typeof said === "string" ? said : "";
}

/**
 * @param {string} text
 * @returns {Record<string, unknown>|null}
 */
function parseObject(text) {
	try {
		return asObject(JSON.parse(text));
	} catch {
		return null;
	}
}

/** @param {OverflowSeat} seat */
const consoleLogFile = (seat) =>
	refillPath(path.join(".overflow-ledger", `${seat.keyVar}.console.jsonl`));

/**
 * @param {OverflowSeat} seat
 * @param {Record<string, unknown>} row
 */
function appendConsoleRow(seat, row) {
	const file = consoleLogFile(seat);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
}

/**
 * @param {OverflowSeat} seat
 * @returns {ConsoleLog}
 */
function readConsoleLog(seat) {
	/** @type {ConsoleLog} */
	const log = { reading: null, lastAttemptAt: null, failure: null };
	for (const { at, credits, why } of readJsonl(consoleLogFile(seat))?.rows ??
		[]) {
		if (typeof at !== "number") continue;
		log.lastAttemptAt = Math.max(log.lastAttemptAt ?? at, at);
		if (Array.isArray(credits) && credits.every(isCredit)) {
			log.reading = { at, credits };
			log.failure = null;
		} else if (typeof why === "string") log.failure = why;
	}
	return log;
}

/**
 * @param {OverflowSeat} seat
 * @param {import("./overflow-budget.js").SeatBudget} budget
 * @param {import("./refill-decide.js").SeatReading[]} plan
 * @param {number} now
 */
function isConsoleReadDue(seat, budget, plan, now) {
	const { lastAttemptAt, readFailure, running, settledUsd } = budget;
	const planSeat = plan.find((s) => s.seat === seat.dir);
	return (
		planSeat !== undefined &&
		!planSeat.weekFull &&
		!planSeat.sessionFull &&
		(lastAttemptAt === null || now - lastAttemptAt >= READ_EVERY_MS) &&
		(readFailure !== null ||
			running > 0 ||
			settledUsd > 0 ||
			isBudgetSpent(budget))
	);
}

module.exports = {
	appendConsoleRow,
	CONSOLE_SCHEMA,
	consoleLogFile,
	isConsoleReadDue,
	NOT_CONNECTED,
	parseConsoleRead,
	readChildWords,
	readConsoleLog,
};
