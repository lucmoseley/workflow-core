#!/usr/bin/env node

const { parseErrLine, gh } = require("./lib/gh.js");
const { scriptPath } = require("./lib/script-path.js");
const { parseOrExit } = require("./lib/cli-args.js");
const { caught } = require("./lib/caught.js");
const { parseIssueNumber } = require("./lib/issue-number.js");
const { findOwnComment, scriptIo } = require("./lib/tracker-ops.js");
const decision = require("./lib/delegated-decision.js");
const { LOW_TOP } = require("./lib/close-rivals.js");
const { fromEnv } = require("./lib/session-id.js");
const { worktreeRoot } = require("./lib/host-root.js");
const { mintOne } = require("./lib/rulings-mint.mts");

const USAGE = `usage: node ${scriptPath("record-delegated-decision.js")} <n> --question "<q>" --taken "<option>" --taken-figure <n>% --runner-up "<option>" --runner-up-figure <n>% --rung-rulings "<fact>|none" --rung-web "<fact>|none" --rung-subagent "<fact>|none" --still-caught yes|no (yes: top two rivals still close, or no option above ${LOW_TOP}%) --reverse "<how>" --governs <path[#heading]>,…|none [--supersedes <id>[,<id>…]] (a decision replacing an earlier one names each id it replaces). It writes no rulings-register entry: it prints the decision's id, R<n>-<k>, for a \`ruling:<id>\` anchor on each line it governs.`;

/** @type {import("./lib/tracker-ops.js").ScriptIo} */
const io = scriptIo("record-delegated-decision");

/**
 * @param {string} repo
 * @param {number} n
 * @param {import("./lib/delegated-decision.js").Entry} entry
 * @returns {{id: string, url: string | null}}
 */
function postedOrMinted(repo, n, entry) {
	try {
		const found = findOwnComment(
			repo,
			n,
			decision.renderComment(entry),
			decision.dropIdLine,
		);
		if (found) {
			io.out(
				`#${n}: this decision's comment is there already — ${found.html_url}\n`,
			);
			return {
				id: decision.idIn(found.body) ?? mint(n),
				url: found.html_url,
			};
		}
	} catch (e) {
		io.fail(
			`could not read #${n}'s comments to rule out a second post (${parseErrLine(e)}). Nothing written — re-run.`,
			1,
		);
	}
	return { id: mint(n), url: null };
}

/** @param {number} n */
function mint(n) {
	try {
		return mintOne(n, worktreeRoot());
	} catch (e) {
		return io.fail(
			`no id was minted for the decision (${caught(e).message}). Nothing written — re-run.`,
			1,
		);
	}
}

/**
 * @param {string} repo
 * @param {number} n
 * @param {string} comment
 * @returns {string}
 */
function post(repo, n, comment) {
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
	const repo = io.trackerOrFail();
	const posted = postedOrMinted(repo, n, parsed.entry);
	const entry = { ...parsed.entry, id: posted.id };
	const url = posted.url ?? post(repo, n, decision.renderComment(entry));
	const file = decision.ledgerPath();
	try {
		if (decision.hasEntry(file, url))
			io.out(`#${n}: the ledger holds this decision already — ${file}\n`);
		else {
			decision.appendEntry(file, {
				at: new Date().toISOString(),
				repo,
				issue: n,
				comment: url,
				session: fromEnv(),
				...entry,
			});
			io.out(`#${n}: ledger line appended — ${file}\n`);
		}
	} catch (e) {
		const { code, message } = caught(e);
		io.fail(
			`HALF DONE: the comment is on #${n} (${url}), but the ledger line was not written to ${file} (${code ?? message}). Re-run the same command once the ledger is writable.`,
			1,
		);
	}
	io.out(
		`#${n}: decision ${entry.id}. Anchor each line it governs with a trailing \`ruling:${entry.id}\` comment.\n`,
	);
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

main();
