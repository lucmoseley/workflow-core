#!/usr/bin/env node

const fs = require("node:fs");
const { writeFd } = require("./lib/write-fd.js");
const readline = require("node:readline");
const { parseJsonlRow } = require("./lib/jsonl.js");
const { transcriptDirs, readTranscriptCorpus } = require("./lib/guard-fires");
const { flagValue, parseOrExit } = require("./lib/cli-args");

const {
	parseCommand,
	walkCommands,
	TEXT_ONLY_PORTS,
} = require("./lib/shell-parse.js");
const { commandName, literal } = require("./lib/shell-words.js");
const { SH_ASSIGN } = require("./lib/shell-script-lexer.js");

/** @typedef {import("./lib/transcript.js").TranscriptRecord} TranscriptRecord */

/** @typedef {"bare" | "wrapped" | "pathspelled" | "scripted"} Invocation */

/**
 * @typedef {object} RunHead
 * @property {string} head
 * @property {"direct" | "wrapper" | "script"} via
 */

/**
 * @typedef {object} CommandHeads
 * @property {boolean} headAsWritten
 * @property {string} head
 * @property {number} length
 * @property {RunHead[]} runs
 */

/**
 * @param {import("./lib/shell-parse.js").Command} c
 * @param {string} head
 * @returns {boolean}
 */
function isHeadAsWritten(c, head) {
	const [first] = c.typed;
	if (head !== c.words[0]) return false;
	if (first === undefined || !c.leading.every((w) => SH_ASSIGN.test(w)))
		return false;
	const before = c.leading.reduce(
		(rest, w) => rest.replace(w, ""),
		c.segment.slice(0, first.start),
	);
	return before.trim() === "";
}

/**
 * @param {string} cmd
 * @returns {CommandHeads[]}
 */
function parseCommands(cmd) {
	const parsed = parseCommand(cmd, [], {});
	/** @param {string | undefined} word */
	const text = (word) =>
		word === undefined ? "" : literal(word, parsed.spans).text;
	/** @type {CommandHeads[]} */
	const out = [];
	walkCommands(
		parsed,
		(c) => {
			const head = text(c.words[0]);
			out.push({
				headAsWritten: isHeadAsWritten(c, head),
				head,
				length: c.words.length,
				runs: c.runs().map((run) => {
					const runHead = text(run.words[0]);
					/** @type {RunHead["via"]} */
					let via = runHead === head ? "direct" : "wrapper";
					const watchedHere = run.watched && commandName(head) === "watch";
					if (run.scriptWords !== null && !watchedHere) via = "script";
					return { head: runHead, via };
				}),
			});
		},
		TEXT_ONLY_PORTS,
	);
	return out;
}

/**
 * @param {CommandHeads[]} commands
 * @param {string} tool
 */
const anchoredFires = (commands, tool) =>
	commands.some((c) => c.headAsWritten && c.head === tool && c.length > 1);

/**
 * @param {RunHead} run
 * @param {string} tool
 * @returns {Invocation | null}
 */
function runInvocation(run, tool) {
	if (commandName(run.head) !== tool) return null;
	if (run.via === "script") return "scripted";
	if (run.via === "wrapper") return "wrapped";
	return run.head === tool ? "bare" : "pathspelled";
}

/** @type {Record<Invocation, number>} */
const RANK = { bare: 0, wrapped: 1, pathspelled: 1, scripted: 2 };

/**
 * @param {CommandHeads[]} commands
 * @param {string} tool
 * @returns {Invocation | null}
 */
function invocation(commands, tool) {
	/** @type {Invocation | null} */
	let best = null;
	for (const c of commands)
		for (const run of c.runs) {
			const inv = runInvocation(run, tool);
			if (inv !== null && (best === null || RANK[inv] < RANK[best])) best = inv;
		}
	return best;
}

/**
 * @param {string} file
 * @param {(cmd: string, id: string) => void} onCommand
 */
async function scan(file, onCommand) {
	const rl = readline.createInterface({
		input: fs.createReadStream(file, { encoding: "utf8" }),
		crlfDelay: Number.POSITIVE_INFINITY,
	});
	for await (const line of rl) scanLine(line, file, onCommand);
}

/**
 * @param {string} line
 * @param {string} file
 * @param {(cmd: string, id: string) => void} onCommand
 */
function scanLine(line, file, onCommand) {
	if (!line.includes('"Bash"')) return;
	const rec = /** @type {TranscriptRecord | null | undefined} */ (
		parseJsonlRow(line)
	);
	const content = rec?.message?.content;
	if (!Array.isArray(content)) return;
	for (const block of content) {
		if (block?.type !== "tool_use" || block?.name !== "Bash") continue;
		const cmd = block?.input?.command;
		if (typeof cmd !== "string" || !cmd) continue;
		onCommand(cmd, block.id || `${file}:${cmd.length}:${cmd.slice(0, 40)}`);
	}
}

/** @param {string} text */
const write = (text) => writeFd(1, text);

/**
 * @returns {{ asJson: boolean, dump: string | null, dirs: string[], limit: number }}
 */
function readFlags() {
	const { flags } = parseOrExit(process.argv.slice(2), {
		usage:
			"usage: node scripts/measure-if-overmatch.js [--dir <path>] [--json] [--limit <n>] [--dump wrapped|scripted]",
		flags: {
			"--dir": "value",
			"--json": "boolean",
			"--limit": "value",
			"--dump": "value",
		},
	});
	const asJson = flags["--json"] === true;
	const dump = flagValue(flags, "--dump") ?? null;
	const given = flagValue(flags, "--dir");
	const dirs = given ? [given] : transcriptDirs();
	const limitArg = flagValue(flags, "--limit");
	const limit = limitArg === undefined ? Number.NaN : Number(limitArg);
	return { asJson, dump, dirs, limit };
}

/**
 * @template {{ file: string }} F
 * @param {F[]} files
 * @param {number} limit
 * @returns {F[]}
 */
function chooseFiles(files, limit) {
	if (!Number.isFinite(limit)) return files;
	return files
		.map((f) => ({ ...f, mtime: fs.statSync(f.file).mtimeMs }))
		.sort((a, b) => b.mtime - a.mtime)
		.slice(0, limit);
}

/**
 * @typedef {object} ToolStats
 * @property {number} matchedUnanchored
 * @property {number} matchedAnchored
 * @property {number} matchedSpaced
 * @property {{bare: number, wrapped: number, pathspelled: number, scripted: number}} invoked
 * @property {number} wrappedMatchedSpaced
 * @property {number} wastedUnanchored
 * @property {number} wastedSpaced
 * @property {Map<string, number>} wasteWords
 */

/**
 * @typedef {object} Counts
 * @property {string[]} tools
 * @property {Set<string>} seen
 * @property {Record<string, ToolStats>} stats
 * @property {number} calls
 * @property {Map<string, number>} dumped
 * @property {string | null} dump
 */

/**
 * @param {string[]} tools
 * @param {string | null} dump
 * @returns {Counts}
 */
function newCounts(tools, dump) {
	/** @type {Record<string, ToolStats>} */
	const stats = {};
	for (const tool of tools) {
		stats[tool] = {
			matchedUnanchored: 0,
			matchedAnchored: 0,
			matchedSpaced: 0,
			invoked: { bare: 0, wrapped: 0, pathspelled: 0, scripted: 0 },
			wrappedMatchedSpaced: 0,
			wastedUnanchored: 0,
			wastedSpaced: 0,
			/** @type {Map<string, number>} */
			wasteWords: new Map(),
		};
	}
	return { tools, seen: new Set(), stats, calls: 0, dumped: new Map(), dump };
}

/**
 * @param {Counts} acc
 * @param {string} cmd
 * @param {string} id
 */
function countCommand(acc, cmd, id) {
	if (acc.seen.has(id)) return;
	acc.seen.add(id);
	acc.calls++;
	const commands = parseCommands(cmd);
	for (const tool of acc.tools) countTool(acc, cmd, commands, tool);
}

/**
 * @param {Counts} acc
 * @param {string} cmd
 * @param {CommandHeads[]} commands
 * @param {string} tool
 */
function countTool(acc, cmd, commands, tool) {
	const s = /** @type {ToolStats} */ (acc.stats[tool]);
	const substring = cmd.includes(tool);
	const spaced = cmd.includes(`${tool} `);
	const inv = invocation(commands, tool);
	if (substring) s.matchedUnanchored++;
	if (spaced) s.matchedSpaced++;
	if (anchoredFires(commands, tool)) s.matchedAnchored++;
	if (inv !== null) s.invoked[inv]++;
	if (inv === "wrapped" && spaced) s.wrappedMatchedSpaced++;
	if (acc.dump && inv === acc.dump) {
		const key = `${tool}\t${cmd}`;
		acc.dumped.set(key, (acc.dumped.get(key) || 0) + 1);
	}
	if (substring && inv === null) {
		s.wastedUnanchored++;
		countWasteWords(s.wasteWords, cmd, tool);
	}
	if (spaced && inv === null) s.wastedSpaced++;
}

/**
 * @param {Map<string, number>} wasteWords
 * @param {string} cmd
 * @param {string} tool
 */
function countWasteWords(wasteWords, cmd, tool) {
	for (const m of cmd.matchAll(
		new RegExp(`[A-Za-z._/-]*${tool}[A-Za-z._/-]*`, "g"),
	)) {
		wasteWords.set(m[0], (wasteWords.get(m[0]) || 0) + 1);
	}
}

/** @param {ToolStats} s */
function buildToolReport(s) {
	const top = [...s.wasteWords.entries()]
		.sort((a, b) => b[1] - a[1])
		.slice(0, 8);
	return {
		matchedUnanchored: s.matchedUnanchored,
		matchedSpaced: s.matchedSpaced,
		matchedAnchored: s.matchedAnchored,
		invoked:
			s.invoked.bare +
			s.invoked.wrapped +
			s.invoked.pathspelled +
			s.invoked.scripted,
		invokedBare: s.invoked.bare,
		invokedWrapped: s.invoked.wrapped,
		invokedPathspelled: s.invoked.pathspelled,
		wrappedMatchedSpaced: s.wrappedMatchedSpaced,
		invokedScripted: s.invoked.scripted,
		wastedUnanchored: s.wastedUnanchored,
		wastedSpaced: s.wastedSpaced,
		wasteShareUnanchored: s.matchedUnanchored
			? s.wastedUnanchored / s.matchedUnanchored
			: 0,
		wasteShareSpaced: s.matchedSpaced ? s.wastedSpaced / s.matchedSpaced : 0,
		topWasteWords: top,
	};
}

/**
 * @param {Map<string, number>} dumped
 * @param {string} dump
 */
function writeDump(dumped, dump) {
	for (const [key, n] of [...dumped.entries()].sort((a, b) => b[1] - a[1])) {
		const [tool, cmd] = key.split("\t");
		if (cmd === undefined) throw new Error(`dump key ${key} has no tab`);
		write(`${n}\t${tool}\t${cmd.replace(/\n/g, " ⏎ ").slice(0, 200)}\n`);
	}
	write(`-- ${dumped.size} distinct ${dump} command(s)\n`);
}

/** @typedef {Record<string, any>} Report */

/**
 * @param {Report} out
 * @param {string[]} tools
 */
function writeText(out, tools) {
	write(`corpus: ${out.transcripts} transcripts, ${out.bashCalls} Bash calls`);
	write(out.unreadable ? `, ${out.unreadable} unreadable\n` : "\n");
	for (const tool of tools) {
		const s = out[tool];
		/** @param {number} n */
		const pct = (n) => `${(n * 100).toFixed(1)}%`;
		write(`\n[${tool}]\n`);
		write(
			`  Bash(*${tool}*)  matched ${s.matchedUnanchored}  wasted ${s.wastedUnanchored} (${pct(s.wasteShareUnanchored)})\n`,
		);
		write(
			`  Bash(*${tool} *) matched ${s.matchedSpaced}  wasted ${s.wastedSpaced} (${pct(s.wasteShareSpaced)})\n`,
		);
		write(`  Bash(${tool} *)  matched ${s.matchedAnchored}  wasted 0\n`);
		write(
			`  invoked ${s.invoked} = bare ${s.invokedBare} + wrapped ${s.invokedWrapped}` +
				` + path-spelled ${s.invokedPathspelled} + scripted ${s.invokedScripted}\n`,
		);
		write(
			`  anchored misses ${s.invoked - s.matchedAnchored} invoking call(s)\n`,
		);
		write(
			`  Bash(*${tool} *) reaches ${s.wrappedMatchedSpaced} of ${s.invokedWrapped} wrapped call(s)\n`,
		);
		write(
			`  top waste words: ${s.topWasteWords
				.map(
					/** @param {[string, number]} pair */ ([word, n]) => `${word} ${n}`,
				)
				.join(", ")}\n`,
		);
	}
}

async function main() {
	const { asJson, dump, dirs, limit } = readFlags();

	const { files, unreadable: unlisted } = readTranscriptCorpus(dirs);
	if (unlisted.length > 0) {
		write(`measure-if-overmatch: cannot read ${unlisted.join(", ")}\n`);
		process.exit(1);
	}
	const chosen = chooseFiles(files, limit);

	const tools = ["git", "gh"];
	const acc = newCounts(tools, dump);
	let unreadable = 0;

	for (const { file } of chosen) {
		try {
			await scan(file, (cmd, id) => countCommand(acc, cmd, id));
		} catch {
			unreadable++;
		}
	}

	/** @type {Report} */
	const out = {
		dirs,
		transcripts: chosen.length,
		unreadable,
		bashCalls: acc.calls,
	};
	for (const tool of tools)
		out[tool] = buildToolReport(/** @type {ToolStats} */ (acc.stats[tool]));

	if (dump) {
		writeDump(acc.dumped, dump);
		return;
	}
	if (asJson) {
		write(`${JSON.stringify(out, null, 2)}\n`);
		return;
	}
	writeText(out, tools);
}

if (require.main === module) {
	main().catch((/** @type {unknown} */ e) => {
		write(
			`measure-if-overmatch: ${e instanceof Error && e.stack ? e.stack : String(e)}\n`,
		);
		process.exit(1);
	});
}

module.exports = { main };
