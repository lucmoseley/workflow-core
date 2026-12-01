const { spawn, spawnSync } = require("node:child_process");
const path = require("node:path");
const { ignoreFailure } = require("./caught.js");
const { childStatus, signalStatus } = require("./signal-status.js");

const SCRIPTS = path.resolve(__dirname, "..");

const INTEROP_SCRIPT = [
	'source "$1" 2>/dev/null',
	"declare -F claude_interop_wedged >/dev/null || exit 0",
	"claude_interop_wedged || exit 0",
	"claude_interop_recovery_text",
	"exit 10",
].join("\n");

// guess, workflow-core#5529
const KILL_GRACE_SECONDS = 5;
// guess, workflow-core#5529
const HELPER_OUTPUT_MAX_BYTES = 64 * 1024 * 1024;

/**
 * @param {string} script
 * @param {string[]} args
 * @param {{env: NodeJS.ProcessEnv, cwd: string, stdin?: string}} opts
 */
function node(script, args, { env, cwd, stdin }) {
	const r = spawnSync(process.execPath, [path.join(SCRIPTS, script), ...args], {
		cwd,
		env,
		input: stdin ?? "",
		encoding: "utf8",
		maxBuffer: HELPER_OUTPUT_MAX_BYTES,
	});
	return {
		status: childStatus(r.status, r.signal, signalStatus("SIGKILL")),
		stdout: r.stdout ?? "",
		stderr: r.stderr ?? (r.error ? `${r.error.message}\n` : ""),
	};
}

/** @param {string} [library] */
function interopProbe(library = path.join(SCRIPTS, "lib", "interop-probe.sh")) {
	return (/** @type {NodeJS.ProcessEnv} */ env) => {
		const r = spawnSync("bash", ["-c", INTEROP_SCRIPT, "interop", library], {
			env,
			encoding: "utf8",
			stdio: ["ignore", "ignore", "pipe"],
		});
		return {
			wedged: r.status === 10,
			recovery: r.status === 10 ? r.stderr : "",
		};
	};
}

/**
 * @param {string[]} argv
 * @param {{cwd: string, env: NodeJS.ProcessEnv, timeoutS: number}} opts
 * @returns {Promise<{status: number, timedOut: boolean, output: string}>}
 */
function launch(argv, { cwd, env, timeoutS }) {
	return new Promise((resolve) => {
		const [file, ...rest] = argv;
		if (file === undefined)
			return resolve({ status: 127, timedOut: false, output: "no command\n" });
		const child = spawn(file, rest, {
			cwd,
			env,
			detached: true,
			stdio: ["inherit", "pipe", "pipe"],
		});
		let output = "";
		/** @type {number | null} */
		let status = null;
		let timedOut = false;
		let settled = false;
		const take = (/** @type {Buffer} */ b) => {
			output += b.toString("utf8");
		};
		child.stdout?.on("data", take);
		child.stderr?.on("data", take);
		const signalGroup = (/** @type {NodeJS.Signals} */ sig) => {
			ignoreFailure(() => {
				if (child.pid) process.kill(-child.pid, sig);
			});
		};
		/** @type {NodeJS.Timeout | undefined} */
		let grace;
		const finish = (/** @type {number} */ code) => {
			if (settled) return;
			settled = true;
			clearTimeout(ceiling);
			clearTimeout(grace);
			child.stdout?.destroy();
			child.stderr?.destroy();
			resolve({ status: code, timedOut, output });
		};
		const ceiling = setTimeout(() => {
			if (status !== null) return finish(status);
			timedOut = true;
			signalGroup("SIGTERM");
			grace = setTimeout(
				() => signalGroup("SIGKILL"),
				KILL_GRACE_SECONDS * 1000,
			);
		}, timeoutS * 1000);
		child.on("error", (e) => {
			output += `${e.message}\n`;
			status = 127;
			finish(127);
		});
		child.on("exit", (code, signal) => {
			status = childStatus(code, signal, signalStatus("SIGKILL"));
			if (timedOut) finish(status);
		});
		child.on("close", () => finish(status ?? 1));
	});
}

/** @param {string} seconds */
function sleep(seconds) {
	return new Promise((resolve) => setTimeout(resolve, Number(seconds) * 1000));
}

function hostPorts() {
	return { node, interop: interopProbe(), launch, sleep };
}

module.exports = { hostPorts };
