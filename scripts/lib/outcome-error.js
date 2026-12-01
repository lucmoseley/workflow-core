/**
 * @typedef {object} Registry
 * @property {WeakMap<Error, "SKIP" | "BROKEN">} thrown
 * @property {WeakSet<Error>} malformed
 */

const REGISTRY = Symbol.for("workflow-core.outcome-error");

/** @returns {Registry} */
function processRegistry() {
	const found = Reflect.get(globalThis, REGISTRY);
	if (found?.thrown instanceof WeakMap && found?.malformed instanceof WeakSet)
		return found;
	/** @type {Registry} */
	const fresh = { thrown: new WeakMap(), malformed: new WeakSet() };
	Reflect.set(globalThis, REGISTRY, fresh);
	return fresh;
}

const { thrown: thrownOutcome, malformed: malformedAnswers } =
	processRegistry();

/**
 * @param {string} message
 * @param {"SKIP" | "BROKEN"} outcome
 * @param {ErrorOptions} [options]
 */
function outcomeError(message, outcome, options) {
	const error = new Error(message, options);
	thrownOutcome.set(error, outcome);
	return error;
}

/** @param {string} message */
function skipError(message) {
	return outcomeError(message, "SKIP");
}

/**
 * @param {string} message
 * @param {ErrorOptions} [options]
 */
function brokenError(message, options) {
	return outcomeError(message, "BROKEN", options);
}

/** @param {unknown} e */
function isOutcomeError(e) {
	return e instanceof Error && thrownOutcome.has(e);
}

/**
 * @param {string} message
 * @param {ErrorOptions} [options]
 */
function malformedAnswerError(message, options) {
	const error = new Error(message, options);
	malformedAnswers.add(error);
	return error;
}

/** @param {unknown} e */
function isMalformedAnswer(e) {
	return e instanceof Error && malformedAnswers.has(e);
}

/** @param {Error} e */
const outcomeOf = (e) => thrownOutcome.get(e);

module.exports = {
	brokenError,
	isMalformedAnswer,
	isOutcomeError,
	malformedAnswerError,
	outcomeOf,
	skipError,
};
