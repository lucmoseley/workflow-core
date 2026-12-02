#!/usr/bin/env node

const fs = require("node:fs");
const { writeFd } = require("./write-fd.js");
const net = require("node:net");
const vm = require("node:vm");
const { noop } = require("./noop.js");
const { shellQuote } = require("./sh-quote.mts");

const NO_ANSWER = 70;

/**
 * @param {number} port
 * @param {{label: string, stdin?: "dash-args"|"always",
 *   env?: Record<string, string>}} opts
 */
const buildServerClient = (
	port,
	{ label, stdin = "dash-args", env = {} },
) => `#!/bin/bash
${Object.entries(env)
	.map(([k, v]) => `export ${k}=${shellQuote(v)}\n`)
	.join(
		"",
	)}unreachable() { echo ${shellQuote(`${label}: no answer from the server on port ${port}`)} >&2; exit ${NO_ANSWER}; }
trap '' PIPE
{ exec 3<>/dev/tcp/127.0.0.1/${port}; } 2>/dev/null || unreachable
piped=${stdin === "always" ? 1 : 0}
${stdin === "always" ? "" : 'for x in "$@"; do [[ $x == - || $x == *@- ]] && piped=1; done\n'}{
	printf '%s\\0' "$(pwd -P)" "$#" "$@"
	for n in $(compgen -e); do printf '%s=%s\\0' "$n" "\${!n}"; done
	printf '\\0%s\\0' "$piped"
	if [[ $piped == 1 ]]; then IFS= read -r -d '' body; printf '%s\\0' "$body"; fi
} >&3
IFS= read -r -d '' status <&3 || unreachable
IFS= read -r -d '' out <&3
IFS= read -r -d '' err <&3
printf '%s' "$out"
printf '%s' "$err" >&2
exit "$status"
`;

/** @param {string} arg */
const isStdinArg = (arg) => arg === "-" || arg.endsWith("@-");

class Exit {
	/** @param {number} code */
	constructor(code) {
		this.code = code;
	}
}

const HOLD = new Error("the handler held the call unanswered");

/** @param {string[]} fields */
function parseRequest(fields) {
	if (fields.length < 2) return null;
	const argc = Number(fields[1]);
	if (fields.length < 2 + argc) return null;
	const end = fields.indexOf("", 2 + argc);
	if (end < 0 || fields.length < end + 2) return null;
	const piped = fields[end + 1] === "1";
	if (piped && fields.length < end + 3) return null;
	/** @type {Record<string, string>} */
	const env = {};
	for (const kv of fields.slice(2 + argc, end)) {
		const at = kv.indexOf("=");
		env[kv.slice(0, at)] = kv.slice(at + 1);
	}
	return {
		cwd: fields[0],
		argv: fields.slice(2, 2 + argc),
		env,
		stdin: piped ? fields[end + 2] : "",
	};
}

/**
 * @param {Function} handler
 * @param {{argv: string[], env: Record<string, string | undefined>, cwd?: string, stdin?: string}} req
 */
function buildCallAnswer(handler, req) {
	let stdout = "";
	let stderr = "";
	let status = 0;
	try {
		handler(
			req.argv,
			req.env,
			req.cwd,
			req.stdin,
			(/** @type {string} */ s) => {
				stdout += s;
			},
			(/** @type {string} */ s) => {
				stderr += s;
			},
			(/** @type {number} */ code) => {
				throw new Exit(code);
			},
			require,
			() => {
				throw HOLD;
			},
		);
	} catch (e) {
		if (e === HOLD) return null;
		if (e instanceof Exit) status = e.code;
		else {
			status = 1;
			stderr += `${e instanceof Error ? e.stack : String(e)}\n`;
		}
	}
	return { status, stdout, stderr };
}

/**
 * @param {Function} handler
 * @param {NonNullable<ReturnType<typeof parseRequest>>} req
 * @param {string} label
 */
function answer(handler, req, label) {
	const answered = buildCallAnswer(handler, req);
	if (answered === null) return null;
	const { status, stdout, stderr } = answered;
	if (`${stdout}${stderr}`.includes("\0"))
		return `1\0\0${label}: the handler answered a NUL, which the wire cannot carry\n\0`;
	return `${status}\0${stdout}\0${stderr}\0`;
}

/** @param {string} source */
const compileHandler = (source, filename = "handler.js") =>
	vm.compileFunction(
		source,
		["argv", "env", "cwd", "stdin", "out", "err", "exit", "require", "hold"],
		{ filename },
	);

/**
 * @param {string} source
 * @param {{env: Record<string, string | undefined>, cwd: string}} at
 * @returns {(args: string[], opts?: import("node:child_process").ExecFileSyncOptions) => string}
 */
function buildHandlerPort(source, { env, cwd }) {
	const handler = compileHandler(source);
	return (args, opts = {}) => {
		const piped = args.some(isStdinArg);
		const stdin = piped ? String(opts.input ?? "") : "";
		const answered = buildCallAnswer(handler, {
			argv: args,
			env,
			cwd,
			stdin,
		});
		if (answered === null)
			throw new Error(
				`gh stub: the handler held gh ${args.join(" ")} unanswered`,
			);
		const { status, stdout, stderr } = answered;
		if (status === 0) return stdout;
		throw Object.assign(
			new Error(`Command failed: gh ${args.join(" ")}\n${stderr}`),
			{ status, stdout, stderr, signal: null },
		);
	};
}

/**
 * @param {string} handlerFile
 * @param {string} label
 */
function serve(handlerFile, label) {
	const handler = compileHandler(
		fs.readFileSync(handlerFile, "utf8"),
		handlerFile,
	);
	const server = net.createServer((sock) => {
		let text = "";
		let heard = false;
		sock.setEncoding("utf8");
		sock.on("data", (chunk) => {
			if (heard) return;
			text += chunk;
			const req = parseRequest(text.split("\0").slice(0, -1));
			if (!req) return;
			heard = true;
			const reply = answer(handler, req, label);
			if (reply !== null) sock.end(reply);
		});
		sock.on("error", noop);
	});
	server.listen(0, "127.0.0.1", () => {
		const at = server.address();
		if (at === null || typeof at === "string")
			throw new Error(`${label}: no TCP port`);
		writeFd(1, `${at.port}\n`);
	});
	process.stdin.on("end", () => process.exit(0));
	process.stdin.resume();
}

if (require.main === module) {
	const [handlerFile, label] = process.argv.slice(2);
	if (!handlerFile || !label)
		throw new Error(
			"stub-server: usage: stub-server.js <handler file> <label>",
		);
	serve(handlerFile, label);
}

module.exports = { buildServerClient, buildHandlerPort };
