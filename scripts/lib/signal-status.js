const { constants } = require("node:os");

const SHELL_SIGNAL_BASE = 128;

/**
 * @param {NodeJS.Signals} name
 * @returns {number}
 */
function signalStatus(name) {
	return SHELL_SIGNAL_BASE + constants.signals[name];
}

/**
 * @param {number | null | undefined} code
 * @param {NodeJS.Signals | null | undefined} signal
 * @param {number} otherwise
 * @returns {number}
 */
function childStatus(code, signal, otherwise) {
	if (code != null) return code;
	return signal && signal in constants.signals
		? signalStatus(signal)
		: otherwise;
}

/**
 * @param {number} status
 * @returns {number | null}
 */
function statusSignal(status) {
	const n = status - SHELL_SIGNAL_BASE;
	return n > 0 && Object.values(constants.signals).includes(n) ? n : null;
}

module.exports = { childStatus, signalStatus, statusSignal };
