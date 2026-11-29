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
 * @param {number | null} code
 * @param {NodeJS.Signals | null | undefined} signal
 * @param {number} otherwise
 * @returns {number}
 */
function childStatus(code, signal, otherwise) {
	if (code !== null) return code;
	return signal && signal in constants.signals
		? signalStatus(signal)
		: otherwise;
}

/**
 * @param {number} status
 * @returns {number | null}
 */
function statusSignal(status) {
	return status > SHELL_SIGNAL_BASE ? status - SHELL_SIGNAL_BASE : null;
}

module.exports = {
	childStatus,
	SHELL_SIGNAL_BASE,
	signalStatus,
	statusSignal,
};
