#!/usr/bin/env node

const { NO_TIMEOUT, spawnRaw } = require("./lib/child-spawn.js");
const path = require("node:path");
const { parseErrLine, gh } = require("./lib/gh.js");
const { scriptPath } = require("./lib/script-path.js");
const { parseOrExit } = require("./lib/cli-args.js");
const { caught } = require("./lib/caught.js");
const { parseIssueNumber } = require("./lib/issue-number.js");
const { findOwnComment, scriptIo } = require("./lib/tracker-ops.js");
const decision = require("./lib/delegated-decision.js");
const { LOW_TOP } = require("./lib/close-rivals.js");
const { fromEnv } = require("./lib/session-id.js");

const USAGE = `usage: node ${scriptPath("record-delegated-decision.js")} <n> --question "<q>" --taken "<option>" --taken-figure <n>% --runner-up "<option>" --runner-up-figure <n>% --rung-rulings "<fact>|none" --rung-web "<fact>|none" --rung-subagent "<fact>|none" --still-caught yes|no (yes: top two rivals still close, or no option above ${LOW_TOP}%) --reverse "<how>" --governs <path[#heading]>,…|none [--supersedes <id>] (a decision departing from a delegated register entry names it)`;

/** @type {import("./lib/tracker-ops.js").ScriptIo} */
const io = scriptIo("record-delegated-decision");

/**
 * @param {string} repo
 * @param {number} n
 * @param {string} comment
 * @returns {string}
 */
function postOnce(repo, n, comment) {
	let found;
	try {
		found = findOwnComment(repo, n, comment);
	} catch (e) {
		return io.fail(
			`could not read #${n}'s comments to rule out a second post (${parseErrLine(e)}). Nothing written — re-run.`,
			1,
		);
	}
	if (found) {
		io.out(
			`#${n}: this decision's comment is there already — ${found.html_url}\n`,
		);
		return found.html_url;
	}
	let printed;
	try {
		printed = gh(
			["issue", "comment", String(n), "--repo", repo, "--body-file", "-"],
			{ input: comment, stdio: ["pipe", "pipe", "pipe"] },
		);
	} catch (e) {
		return io.fail(
			`posting the comment on #${n} failed (${parseErrLine(e)}). Nothing written — re-run.`,
			1,
		);
	}
	const url = /https:\/\/\S+#issuecomment-\d+/.exec(printed)?.[0];
	if (!url)
		return io.fail(
			`HALF DONE: the comment is on #${n}, but gh printed no comment URL, so the ledger line was not written and the morning review will not list this decision. Re-run the same command to write it.`,
			1,
		);
	io.out(`#${n}: comment posted — ${url}\n`);
	return url;
}

function main() {
	const { flags, positionals } = parseOrExit(process.argv.slice(2), {
		usage: USAGE,
		flags: decision.FLAGS,
		min: 1,
	});
	const ticket = positionals[0] ?? "";
	const n = parseIssueNumber(ticket);
	if (n === null) io.fail(`'${ticket}' is not an issue number. ${USAGE}`, 2);

	const parsed = decision.entryFrom(flags);
	if ("faults" in parsed)
		io.fail(
			`refused, nothing written:\n${parsed.faults.map((f) => `  - ${f}`).join("\n")}\n${USAGE}`,
			2,
		);
	const { entry } = parsed;
	if ((entry.governs ?? []).length > 0) {
		const { readHomeRefusal } = require("./lib/commit-home.mts");
		const { worktreeRoot } = require("./lib/host-root.js");
		const refused = readHomeRefusal(worktreeRoot());
		if (refused !== null) io.fail(refused, 2);
	}

	const repo = io.trackerOrFail();
	const file = decision.ledgerPath();
	const url = postOnce(repo, n, decision.renderComment(entry));

	try {
		if (decision.hasEntry(file, url)) {
			io.out(`#${n}: the ledger holds this decision already — ${file}\n`);
			writeRegisterEntry(n, url, entry, flags);
			payYouDecide(n);
			return;
		}
		decision.appendEntry(file, {
			at: new Date().toISOString(),
			repo,
			issue: n,
			comment: url,
			session: fromEnv(),
			...entry,
		});
	} catch (e) {
		const { code, message } = caught(e);
		io.fail(
			`HALF DONE: the comment is on #${n} (${url}), but the ledger line was not written to ${file} (${code ?? message}). Re-run the same command once the ledger is writable.`,
			1,
		);
	}
	io.out(`#${n}: ledger line appended — ${file}\n`);
	writeRegisterEntry(n, url, entry, flags);
	payYouDecide(n);
}

/** @param {number} n */
function payYouDecide(n) {
	const sid = fromEnv();
	if (!sid) return;
	const { payDebt } = require("./lib/rulings-owed.mts");
	if ("paid" in payDebt(sid, { cause: "delegated", issue: n }))
		io.out(`#${n}: paid the "you decide" answer this decision records.\n`);
}

/**
 * @param {number} n
 * @param {string} url
 * @param {import("./lib/delegated-decision.js").Entry} entry
 * @param {Record<string, string | true>} flags
 */
function writeRegisterEntry(n, url, entry, flags) {
	const governs = entry.governs ?? [];
	if (governs.length === 0) return;
	const { loadRegister } = require("./lib/rulings.mts");
	const { worktreeRoot } = require("./lib/host-root.js");
	const root = worktreeRoot();
	if (loadRegister(root).entries.some((e) => e.source === url)) {
		io.out(`#${n}: the rulings register holds this decision already.\n`);
		return;
	}
	const supersedes = flags["--supersedes"];
	const r = spawnRaw(
		process.execPath,
		[
			path.join(__dirname, "record-ruling.mts"),
			String(n),
			"--delegated",
			url,
			"--statement",
			entry.taken.option,
			"--governs",
			governs.join(","),
			...(typeof supersedes === "string"
				? ["--supersedes", supersedes, "--build-ticket", String(n)]
				: []),
		],
		{
			cwd: root,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
			timeout: NO_TIMEOUT,
		},
	);
	io.out(r.stdout);
	if (r.status !== 0)
		io.fail(
			`HALF DONE: the comment and ledger line are written (${url}), but the rulings-register entry for the paths it governs was not:\n${r.error ? `${r.error.message}\n` : ""}${r.stderr}Re-run the same command to write it.`,
			1,
		);
}

main();
