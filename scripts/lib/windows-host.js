const { runCommand } = require("./run-command.js");

const powershellBin = () =>
	process.env.WFC_POWERSHELL ||
	"/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe";

const CHROME_EXE = "/mnt/c/Program Files/Google/Chrome/Application/chrome.exe";

/** @param {NodeJS.ProcessEnv} [env] */
const wevtutilBin = (env = process.env) =>
	env.WFC_WEVTUTIL || "/mnt/c/Windows/System32/wevtutil.exe";

const SCHTASKS_EXE = "/mnt/c/Windows/System32/schtasks.exe";

/**
 * @param {string} name
 * @returns {string | null}
 */
const runTask = (name) => runCommand(SCHTASKS_EXE, ["/Run", "/TN", name]).error;

/** @param {string} p */
function toWin(p) {
	const r = runCommand(process.env.WFC_WSLPATH || "wslpath", ["-w", p]);
	if (r.error !== null) throw new Error(r.error);
	return r.out;
}

module.exports = { CHROME_EXE, powershellBin, runTask, toWin, wevtutilBin };
