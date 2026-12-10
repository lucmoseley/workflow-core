import fs from "node:fs";
import path from "node:path";
import { foldPostedText } from "./script-path.js";

const WRITE_VERBS = new Set([
	"create",
	"comment",
	"edit",
	"close",
	"reopen",
	"review",
	"merge",
]);
const TEXT_FLAGS = new Set(["--body", "-b", "--title", "-t"]);
const CLOSE_TEXT_FLAGS = new Set([...TEXT_FLAGS, "--comment", "-c"]);
const FILE_FLAGS = new Set(["--body-file", "-F"]);
const FIELD_FLAGS = new Set(["-f", "--raw-field", "-F", "--field"]);
const TYPED_FIELD_FLAGS = new Set(["-F", "--field"]);
const POSTED_FIELD = /^(body|title)=/;
const ANY_FIELD = /^[\w[\]-]+=/;

export interface PostOpts {
	input?: string | NodeJS.ArrayBufferView;
	cwd?: string | URL;
	env?: NodeJS.ProcessEnv;
	stdio?: unknown;
}

interface Call {
	words: string[];
	opts: PostOpts;
	cwd: string;
	fold: (text: string) => string;
	fields: RegExp;
}

interface Flag {
	name: string;
	value: string;
	at: number;
	joined: boolean;
}

export function foldPostedCall<O extends PostOpts>(
	args: string[],
	opts: O,
): { args: string[]; opts: O } {
	const folder = pickFolder(args[0] ?? "", args[1] ?? "");
	if (folder === null) return { args, opts };
	const cwd = opts.cwd === undefined ? process.cwd() : String(opts.cwd);
	const env = opts.env ?? process.env;
	let call: Call = {
		words: [...args],
		opts,
		cwd,
		fold: (text) => foldPostedText(text, env, cwd),
		fields: folder.fields,
	};
	for (let i = 1; i < call.words.length; i++) {
		const flag = parseFlag(call.words, i);
		const next = flag && folder.fold(call, flag);
		if (!next) continue;
		call = next;
		if (!flag.joined) i++;
	}
	return { args: call.words, opts: call.opts as O };
}

interface Folder {
	fields: RegExp;
	fold: (call: Call, flag: Flag) => Call | null;
}

function pickFolder(group: string, verb: string): Folder | null {
	if (group === "api") return { fields: POSTED_FIELD, fold: foldField };
	if (group === "workflow" && verb === "run")
		return { fields: ANY_FIELD, fold: foldField };
	if ((group === "issue" || group === "pr") && WRITE_VERBS.has(verb))
		return {
			fields: POSTED_FIELD,
			fold: (call, flag) =>
				foldIssueFlag(
					call,
					flag,
					verb === "close" ? CLOSE_TEXT_FLAGS : TEXT_FLAGS,
				),
		};
	return null;
}

function parseFlag(words: string[], i: number): Flag | null {
	const word = words[i] ?? "";
	const eq = word.startsWith("--") ? word.indexOf("=") : -1;
	if (eq >= 0)
		return {
			name: word.slice(0, eq),
			value: word.slice(eq + 1),
			at: i,
			joined: true,
		};
	const value = words[i + 1];
	return value === undefined
		? null
		: { name: word, value, at: i + 1, joined: false };
}

function put(call: Call, flag: Flag, value: string): Call {
	const words = [...call.words];
	words[flag.at] = flag.joined ? `${flag.name}=${value}` : value;
	return { ...call, words };
}

function foldIssueFlag(
	call: Call,
	flag: Flag,
	texts: Set<string>,
): Call | null {
	if (texts.has(flag.name)) return put(call, flag, call.fold(flag.value));
	if (!FILE_FLAGS.has(flag.name)) return null;
	if (flag.value === "-") return foldInput(call);
	const folded = foldFile(call, flag.value);
	if (folded === null) return call;
	if (call.opts.input !== undefined)
		throw new Error(
			`gh-posted: a body file and a piped input both stand on one call (${flag.value})`,
		);
	return pipeIn(put(call, flag, "-"), folded);
}

function foldField(call: Call, flag: Flag): Call | null {
	if (!FIELD_FLAGS.has(flag.name) || !call.fields.test(flag.value)) return null;
	const key = flag.value.slice(0, flag.value.indexOf("="));
	const given = flag.value.slice(key.length + 1);
	if (!TYPED_FIELD_FLAGS.has(flag.name) || !given.startsWith("@"))
		return put(call, flag, `${key}=${call.fold(given)}`);
	if (given === "@-") return foldInput(call);
	const folded = foldFile(call, given.slice(1));
	if (folded === null) return call;
	const words = [...call.words];
	const from = flag.joined ? flag.at : flag.at - 1;
	words.splice(from, flag.joined ? 1 : 2, "-f", `${key}=${folded}`);
	return { ...call, words };
}

function foldFile(call: Call, file: string): string | null {
	const text = fs.readFileSync(path.resolve(call.cwd, file), "utf8");
	const folded = call.fold(text);
	return folded === text ? null : folded;
}

function foldInput(call: Call): Call {
	const { input } = call.opts;
	if (input === undefined) return call;
	const text =
		typeof input === "string"
			? input
			: Buffer.from(input.buffer, input.byteOffset, input.byteLength).toString(
					"utf8",
				);
	return { ...call, opts: { ...call.opts, input: call.fold(text) } };
}

function pipeIn(call: Call, input: string): Call {
	const stdio = Array.isArray(call.opts.stdio)
		? ["pipe", ...call.opts.stdio.slice(1)]
		: ["pipe", "pipe", "pipe"];
	return { ...call, opts: { ...call.opts, input, stdio } };
}
