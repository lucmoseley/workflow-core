#!/usr/bin/env node
// #7728
import {
	type Asked,
	acceptFaults,
	askedInComments,
	askedInTranscript,
	isSaidInTranscript,
	parseAccepts,
	pickAsked,
	unflaggedFaults,
} from "./lib/approval-accepts.mts";
import { caught } from "./lib/caught.js";
import { parseOrCode } from "./lib/cli-args.js";
import { now } from "./lib/clock.js";
import { readHomeRefusal } from "./lib/commit-home.mts";
import { closeDeclines, DECLINES_REL, readDeclines } from "./lib/declines.mts";
import { readDelegatedIds } from "./lib/delegated-ledger.mts";
import { readText } from "./lib/file-read.js";
import { fileThrough, readFilerOutcome } from "./lib/file-through.js";
import { gh, ghIssueListAll, parseErrLine } from "./lib/gh.js";
import { transcriptPath } from "./lib/hook-message.js";
import { worktreeRoot } from "./lib/host-root.js";
import { type IssueComment, readIssueComments } from "./lib/issue-comments.mts";
import { parseIssueNumber } from "./lib/issue-number.js";
import { objectsIn } from "./lib/json-shape.mts";
import { entryAt } from "./lib/list-entry.mts";
import { localDate } from "./lib/local-date.js";
import { readPostedComments } from "./lib/posted-comments.mts";
import { requiredGroup } from "./lib/regex-group.mts";
import {
	ACCEPTS_RULE,
	BINDING_BAR,
	byId,
	citedIds,
	describeEntry,
	isPick,
	PICK_RULE,
	PICKS,
	parseRegister,
	type Register,
	requiredFor,
	WORDS_KINDS,
	WORDS_RULE,
} from "./lib/rulings.mts";
import {
	bulleted,
	commitRulings,
	entryIds,
	type Flags,
	flagList,
	governsList,
	halfDone,
	flagText as text,
} from "./lib/rulings-cli.mts";
import { buildKeysLine, buildPathsLine } from "./lib/rulings-lines.mts";
import { reservePastPostedIds } from "./lib/rulings-mint.mts";
import {
	addDebt,
	answeredRoundFault,
	askSource,
	type Debt,
	delegatedSource,
	describeDebt,
	findDebt,
	joinPaidIds,
	owedDebt,
	payDebt,
	questionsLeft,
	readAnsweredIds,
	readOwed,
	readRecordedAt,
	recordPaid,
	type Want,
} from "./lib/rulings-owed.mts";
import { PAID_REL } from "./lib/rulings-paths.mts";
import {
	type Addition,
	type Draft,
	type Plan,
	planAddition,
	planWrite,
	readTexts,
	type Texts,
	type Written,
	writeTexts,
	writtenPaths,
} from "./lib/rulings-write.mts";
import { buildScriptFilerArgv } from "./lib/script-filer-argv.js";
import { scriptPath } from "./lib/script-path.js";
import { fromEnv } from "./lib/session-id.js";
import { takesLabel } from "./lib/takes-label.js";
import { scriptIo } from "./lib/tracker-ops.js";

const SELF = scriptPath("record-ruling.mts");
const USAGE = `usage:
  node ${SELF} <n> [--question <q>] --statement "<text>" --words ${WORDS_KINDS.join("|")} --source "<repo#n Q<q> (<letter>), comment link>" [--pick ${PICKS.join("|")}] [--accepts D<ticket>-<n>[,…]|none] [--keys <key>,…] [--new-key "<key>=<synonym>|<synonym>…"]… [--governs <path[#heading]>,…] [--supersedes <id>[,<id>…] | --reverses <id>[,<id>…]] [--said "<his message, or a passage of it, word for word>"] [--no-build "<why>" | --build-ticket <n>]
  node ${SELF} <n> --add-to <id of an entry already recorded> (--supersedes | --reverses) <id>[,<id>…] [--said "<his message, or a passage of it, word for word>"] [--no-build "<why>" | --build-ticket <n>]
  node ${SELF} <n> [--question <q>] --none "<why the answer rules nothing>" [--you-decide]
${BINDING_BAR} ${WORDS_RULE} ${PICK_RULE} ${ACCEPTS_RULE}`;

const FLAGS = {
	"--question": "value",
	"--statement": "value",
	"--words": "value",
	"--pick": "value",
	"--accepts": "value",
	"--source": "value",
	"--said": "value",
	"--keys": "value",
	"--new-key": "list",
	"--governs": "value",
	"--supersedes": "value",
	"--reverses": "value",
	"--add-to": "value",
	"--no-build": "value",
	"--build-ticket": "value",
	"--none": "value",
	"--you-decide": "boolean",
} as const;

const io = scriptIo("record-ruling");

function parseNewKeys(raw: string[], faults: string[]) {
	const keys: Record<string, string[]> = {};
	for (const spec of raw) {
		const at = spec.indexOf("=");
		const key = (at < 0 ? spec : spec.slice(0, at)).trim();
		const syns = at < 0 ? [] : spec.slice(at + 1).split("|");
		const words = syns.map((s) => s.trim()).filter(Boolean);
		if (!key || words.length === 0)
			faults.push(
				`--new-key "${spec}" must be <key>=<synonym>|<synonym>…, with at least one synonym`,
			);
		else keys[key] = words;
	}
	return keys;
}

interface Retire {
	ids: string[];
	as: "superseded" | "reversed";
}

function retireOf(flags: Flags, faults: string[]): Retire | null {
	const sup = text(flags, "--supersedes");
	const rev = text(flags, "--reverses");
	if (sup && rev) faults.push("give --supersedes or --reverses, not both");
	if (!sup && !rev) return null;
	const ids = entryIds(flags, sup ? "--supersedes" : "--reverses", faults);
	return { ids, as: sup ? "superseded" : "reversed" };
}

interface Built {
	retire: Retire | null;
	governs: string[];
}

function rulingDrafts(
	flags: Flags,
	faults: string[],
	today: string,
	governs: string[],
): Draft[] {
	const words = text(flags, "--words");
	if (!WORDS_KINDS.includes(words))
		faults.push(`--words must be one of ${WORDS_KINDS.join(", ")}`);
	const pick = text(flags, "--pick");
	if (words === "accepted-option" && !isPick(pick))
		faults.push(
			`--words accepted-option takes --pick ${PICKS.join("|")}: ${PICK_RULE}`,
		);
	if (words !== "accepted-option" && pick)
		faults.push("--pick goes only with --words accepted-option");
	const accepts = acceptsOf(flags, words, faults);
	return [
		{
			wordsKind: words,
			...(isPick(pick) ? { pick } : {}),
			...(accepts ? { accepts } : {}),
			source: text(flags, "--source"),
			date: today,
			governs,
			keys: flagList(flags, "--keys"),
			statement: text(flags, "--statement"),
		},
	];
}

function readAskedInChat(question: string): Asked | null {
	const sid = fromEnv();
	if (!sid) return null;
	const transcript = readOwnTranscript(sid);
	return transcript === null ? null : askedInTranscript(transcript, question);
}

function readOwnTranscript(sid: string): string | null {
	const transcript = readText(transcriptPath(null, sid));
	if (transcript.state === "unreadable")
		io.warn(`this session's transcript was not read: ${transcript.message}`);
	return transcript.state === "read" ? transcript.data : null;
}

function isSaidByFounder(flags: Flags): boolean {
	const sid = fromEnv();
	if (!sid) return false;
	const transcript = readOwnTranscript(sid);
	return (
		transcript !== null && isSaidInTranscript(transcript, text(flags, "--said"))
	);
}

function readAskedOnIssue(flags: Flags, question: string): Asked | null {
	const sid = fromEnv();
	const owed = sid ? findDebt(readOwed(sid), { question })?.source : undefined;
	const link =
		COMMENT_LINK.exec(text(flags, "--source")) ?? COMMENT_LINK.exec(owed ?? "");
	if (!link) return null;
	const round = readLinkedRound(link);
	if ("why" in round) {
		io.warn(`the linked round was not read: ${round.why}`);
		return null;
	}
	return askedInComments(
		round.comments,
		round.id,
		question,
		readPostedComments(),
	);
}

function readAsked(flags: Flags, question: string): Asked[] {
	// ruling:R8394-1
	return pickAsked(
		readAskedOnIssue(flags, question),
		readAskedInChat(question),
	);
}

function acceptsOf(
	flags: Flags,
	words: string,
	faults: string[],
): string[] | null {
	const question = questionOf(flags);
	const asked = question ? readAsked(flags, question) : [];
	if (flags["--accepts"] === undefined) {
		if (words === "accepted-option")
			faults.push(...unflaggedFaults(question, asked));
		return null;
	}
	if (words !== "accepted-option")
		faults.push("--accepts goes only with --words accepted-option");
	const ids = parseAccepts(text(flags, "--accepts"), faults);
	faults.push(
		...acceptFaults({
			rows: readDeclines(worktreeRoot()),
			ids,
			question,
			asked,
		}),
	);
	return ids;
}

function isFounderOwed(flags: Flags): boolean {
	const sid = fromEnv();
	if (!sid) return false;
	const want = answerWant(flags);
	return want !== null && findDebt(readOwed(sid), want) !== undefined;
}

const questionOf = (flags: Flags) =>
	text(flags, "--question").replace(/^Q/i, "");

const COMMENT_LINK =
	/https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(?:issues|pull)\/(\d+)#issuecomment-(\d+)/i;

function readLinkedRound(
	link: RegExpExecArray,
): { id: string; comments: IssueComment[] } | { why: string } {
	const group = (g: number) => requiredGroup(link, g, COMMENT_LINK);
	const [owner, repo, n, id] = [group(1), group(2), group(3), group(4)];
	const home = io.trackerOrFail().split("/")[0] ?? "";
	if (owner.toLowerCase() !== home.toLowerCase())
		return { why: `${owner}/${repo} is not a ${home} tracker` };
	try {
		return { id, comments: readIssueComments(`${owner}/${repo}`, Number(n)) };
	} catch (e) {
		return {
			why: `${owner}/${repo}#${n}'s comments were not read (${parseErrLine(e)})`,
		};
	}
}

function sourceRoundFault(link: RegExpExecArray, question: string) {
	const round = readLinkedRound(link);
	return "why" in round
		? round.why
		: answeredRoundFault(
				round.id,
				round.comments,
				question,
				readPostedComments(),
			);
}

function isSourceRoundAnswered(
	source: string,
	question: string,
	from: string,
): boolean {
	const link = COMMENT_LINK.exec(source);
	if (!link) return false;
	const fault = sourceRoundFault(link, question);
	if (fault) io.warn(`${from} backs no answered round: ${fault}.`);
	return fault === null;
}

const ADD_TO_FLAGS = [
	"--add-to",
	"--supersedes",
	"--reverses",
	"--said",
	"--no-build",
	"--build-ticket",
];

const isDelegated = (id: string) => readDelegatedIds(worktreeRoot()).has(id);

const Q_NUMBER = /\bQ(\d+)\b/i;

function parseQuestion(source: string): string {
	const m = Q_NUMBER.exec(source);
	return m ? requiredGroup(m, 1, Q_NUMBER) : "";
}

function buildAddition(
	flags: Flags,
	given: readonly string[],
	recordedAt: Addition["recordedAt"],
	reg: Register,
): (Built & { addition: Addition }) | { faults: string[] } {
	const faults: string[] = [];
	const extra = given.filter((f) => !ADD_TO_FLAGS.includes(f));
	if (extra.length > 0)
		faults.push(`--add-to does not take ${extra.join(", ")}`);
	const [addTo = "", ...more] = entryIds(flags, "--add-to", faults);
	if (!addTo || more.length > 0) faults.push("--add-to names one entry id");
	const retire = retireOf(flags, faults);
	if (!retire)
		faults.push(
			"--add-to takes --supersedes or --reverses, naming the entries to add",
		);
	const entry = byId(reg, addTo);
	const governs = entry?.governs ?? [];
	faults.push(...buildFaults(flags, reg, { retire, governs }));
	if (faults.length > 0 || !retire) return { faults };
	const source = entry?.source ?? "";
	const byFounder = () =>
		readAnsweredIds(worktreeRoot()).has(addTo) || // ruling:R8445-1
		isSaidByFounder(flags) ||
		isSourceRoundAnswered(source, parseQuestion(source), `${addTo}'s source`);
	return {
		addition: {
			ids: retire.ids,
			as: retire.as,
			addTo,
			recordedAt,
			byFounder,
			isDelegated,
		},
		retire,
		governs,
	};
}

function buildWrite(
	flags: Flags,
	newKeys: string[],
	faults: string[],
	today: string,
): Built & { plan: Plan } {
	const retire = retireOf(flags, faults);
	const governs = governsList(flags, worktreeRoot(), faults);
	const draft = rulingDrafts(flags, faults, today, governs);
	for (const f of ["--statement", "--source"])
		if (!text(flags, f)) faults.push(`${f} is missing or empty`);
	const byFounder = () =>
		isFounderOwed(flags) ||
		(text(flags, "--words") === "founder-prose" && isSaidByFounder(flags)) ||
		isSourceRoundAnswered(
			text(flags, "--source"),
			questionOf(flags),
			"--source",
		);
	return {
		plan: {
			drafts: draft,
			newKeys: parseNewKeys(newKeys, faults),
			...(retire
				? {
						retire: { ...retire, byFounder, isDelegated },
					}
				: {}),
		},
		retire,
		governs,
	};
}

interface Commit {
	root: string;
	issue: number;
	written: Written;
	what: string;
	ledgered: boolean;
	declinesAccepted: boolean;
}

function commit({
	root,
	issue,
	written,
	what,
	ledgered,
	declinesAccepted,
}: Commit): void {
	const subject = `Record ${what} in the rulings register (#${issue})`;
	const paths = [
		...writtenPaths(written.texts),
		...(ledgered ? [PAID_REL] : []),
		...(declinesAccepted ? [DECLINES_REL] : []),
	];
	const done = commitRulings(root, subject, paths);
	if (!done.ok)
		io.fail(
			halfDone(
				`the register (${written.ids.join(", ") || what})`,
				done,
				`#${issue}`,
			),
			1,
		);
	io.out(`Committed: ${subject}. ${landHint(issue)}\n`);
}

function citers(repo: string, old: string): number[] {
	return objectsIn(
		ghIssueListAll(`the open issues citing ${old}`, [
			"--repo",
			repo,
			"--state",
			"open",
			"--search",
			`"${old}" in:body`,
			"--json",
			"number,body",
		]),
	).flatMap((r) =>
		typeof r.number === "number" &&
		citedIds(typeof r.body === "string" ? r.body : "").includes(old)
			? [r.number]
			: [],
	);
}

function tellCiters(repo: string, { old, successor, as }: Retired): void {
	let found: number[];
	try {
		found = citers(repo, old.id);
	} catch (e) {
		io.warn(
			`the open issues citing ${old.id} were not searched (${parseErrLine(e)}): search ${repo} for "${old.id}" and tell each its successor is ${successor.id}.`,
		);
		return;
	}
	const body = `**Ruling replaced:** this issue's \`Rulings:\` line cites ${old.id}, which is now ${as} and deleted from the register. Its successor is ${describeEntry(successor)}. Cite ${successor.id} in its place, and re-check the work against it.\n`;
	for (const number of found) {
		try {
			gh(
				[
					"issue",
					"comment",
					String(number),
					"--repo",
					repo,
					"--body-file",
					"-",
				],
				{ input: body, stdio: ["pipe", "pipe", "pipe"] },
			);
			io.out(
				`#${number} cites ${old.id}: told its successor is ${successor.id}.\n`,
			);
		} catch (e) {
			io.warn(
				`#${number} cites ${old.id}, but the comment naming ${successor.id} failed (${parseErrLine(e)}); post it by hand.`,
			);
		}
	}
	if (found.length === 0) io.out(`No open issue cites ${old.id}.\n`);
}

type Retired = Written["retired"][number];

interface Retirement {
	olds: Retired["old"][];
	successor: Retired["successor"];
	as: Retired["as"];
}

const oldIdsOf = ({ olds }: Retirement) => olds.map((o) => o.id).join(", ");

function buildTicketBody(texts: Texts, n: number, retirement: Retirement) {
	const { olds, successor, as } = retirement;
	const oldIds = oldIdsOf(retirement);
	const paths = [
		...new Set([...olds.flatMap((o) => o.governs), ...successor.governs]),
	];
	const draft = (cited: string[]) => `## What to build

${olds.map(describeEntry).join("; ")} ${olds.length > 1 ? "are" : "is"} ${as} by ${successor.id}, recorded on #${n}. Bring every file ${oldIds} governed into line with ${successor.id}: "${successor.statement}".

## Acceptance criteria

- [ ] Each governed path below honours ${successor.id}, and its commit names it on a \`Rulings:\` trailer.

Rulings: ${cited.join(", ")}
${buildPathsLine(paths)}${successor.keys.length > 0 ? `\n${buildKeysLine(successor.keys)}` : ""}
`;
	const reg = parseRegister(texts.register, texts.keys);
	const ids = [
		successor.id,
		...requiredFor(reg, draft([successor.id]))
			.map((e) => e.id)
			.filter((id) => id !== successor.id),
	];
	return draft(ids);
}

function fileBuild(
	texts: Texts,
	n: number,
	retirement: Retirement,
	root: string,
): void {
	const { successor } = retirement;
	const oldIds = oldIdsOf(retirement);
	const run = fileThrough(
		buildScriptFilerArgv({
			title: `Bring ${oldIds}'s governed files into line with ${successor.id}`,
			labels: [takesLabel("implement")],
			placement: {
				standalone: `builds the change ${successor.id} makes to ${oldIds}, recorded on #${n}`,
			},
			origin: "founder",
		}),
		buildTicketBody(texts, n, retirement),
		root,
	);
	const outcome = readFilerOutcome(run);
	if ("why" in outcome) {
		io.warn(
			`the build ticket for ${successor.id} was not filed (${outcome.why}). File a takes:implement ticket whose Rulings: line names ${successor.id}.`,
		);
		return;
	}
	const sid = fromEnv();
	if (sid)
		payDebt(sid, {
			cause: "filing",
			repo: io.trackerOrFail(),
			issue: outcome.n,
		});
	io.out(
		`Filed #${outcome.n}: brings ${oldIds}'s files into line with ${successor.id}.\n`,
	);
}

interface FollowThrough {
	flags: Flags;
	issue: number;
	root: string;
	written: Written;
}

function followThrough({ flags, issue, root, written }: FollowThrough): void {
	if (written.retired.length === 0) return;
	const repo = io.trackerOrFail();
	const ticket = text(flags, "--build-ticket");
	const noBuild = text(flags, "--no-build");
	for (const r of written.retired) tellCiters(repo, r);
	if (ticket) io.out(`The build is #${ticket}.\n`);
	else if (noBuild) io.out(`No build ticket: ${noBuild}\n`);
	else {
		const { successor, as } = entryAt(written.retired, 0, "a retired entry");
		const olds = written.retired.map((r) => r.old);
		fileBuild(written.texts, issue, { olds, successor, as }, root);
	}
}

function buildFaults(flags: Flags, reg: Register, built: Built) {
	const { retire } = built;
	const faults: string[] = [];
	const noBuild = text(flags, "--no-build");
	const ticket = text(flags, "--build-ticket");
	if ((noBuild || ticket) && !retire)
		faults.push(
			"--no-build and --build-ticket apply only to a supersession or a reversal",
		);
	if (noBuild && ticket)
		faults.push("give --no-build or --build-ticket, not both");
	if (ticket && parseIssueNumber(ticket) === null)
		faults.push(`--build-ticket ${ticket} is not an issue number`);
	if (!retire) return faults;
	if (noBuild) {
		const governs = [
			...retire.ids.flatMap((id) => byId(reg, id)?.governs ?? []),
			...built.governs,
		];
		if (governs.length > 0)
			faults.push(
				`--no-build applies only where the entries govern no paths; these govern ${governs.join(", ")}, so a build ticket is filed`,
			);
	}
	return faults;
}

function answerWant(flags: Flags): Want | null {
	const q = questionOf(flags);
	if (q) return { question: q };
	const proseRetire =
		text(flags, "--words") === "founder-prose" &&
		(flags["--supersedes"] !== undefined || flags["--reverses"] !== undefined);
	return flags["--none"] !== undefined || proseRetire
		? { cause: "reversal" }
		: null;
}

function wantOf(flags: Flags, issue: number, sid: string): Want | null {
	const filing: Want = { cause: "filing", repo: io.trackerOrFail(), issue };
	const owesFiling =
		flags["--question"] === undefined &&
		findDebt(readOwed(sid), filing) !== undefined;
	return owesFiling ? filing : answerWant(flags);
}

interface OwedPayment {
	sid: string;
	want: Want;
	debt: Debt;
}

function owedFor(
	flags: Flags,
	issue: number,
	mustPay: boolean,
): OwedPayment | null {
	const sid = fromEnv();
	const want = sid ? wantOf(flags, issue, sid) : null;
	if (!sid || !want) {
		if (mustPay)
			io.fail(
				sid
					? "--none pays an owed question: name it with --question <q>. Nothing written."
					: "no session id (CLAUDE_CODE_SESSION_ID is unset), so there is no owed entry to pay. Nothing written.",
				2,
			);
		return null;
	}
	const owed = owedDebt(sid, want);
	if ("why" in owed) {
		if (mustPay) io.fail(`${owed.why}. Nothing written.`, 2);
		io.out(`Note: this write paid no owed entry (${owed.why}).\n`);
		return null;
	}
	return { sid, want, debt: owed.debt };
}

function ledgerPayment(
	{ debt, want, sid }: OwedPayment,
	why: string,
	issue: number,
) {
	const ask = "question" in want ? debt.asks?.[want.question] : undefined;
	const check = debt.cause;
	if (ask)
		recordPaid({ source: askSource(ask), why, session: sid, issue, check });
	const whole =
		debt.cause === "filing" ||
		(debt.cause === "github" && questionsLeft(debt, want).length === 0);
	if (whole)
		recordPaid({
			source: debt.source,
			why,
			session: sid,
			issue,
			...(debt.cause === "filing" ? {} : { check }),
		});
	return ask !== undefined || whole;
}

const landHint = (n: number) =>
	`It cites #${n}, so the close waits until it lands through your queue ref (\`node ${scriptPath("session-checkout.js")} land\`).`;

function commitPaid(issue: number): void {
	const subject = `Record that #${issue}'s round rules nothing (#${issue})`;
	const done = commitRulings(worktreeRoot(), subject, [PAID_REL]);
	if (!done.ok)
		io.fail(
			`${halfDone("the payment", done, `#${issue}`)} Then run this command again: the round stays owed until it does.`,
			1,
		);
	io.out(`Committed: ${subject}. ${landHint(issue)}\n`);
}

function runNone(flags: Flags, issue: number): number {
	const none = text(flags, "--none");
	if (!none)
		io.fail("--none says why the answer rules nothing. Nothing written.", 2);
	const owed = owedFor(flags, issue, true);
	if (owed) {
		if (ledgerPayment(owed, none, issue)) commitPaid(issue);
		payDebt(owed.sid, owed.want);
		io.out(`Paid: ${describeDebt(owed.debt)} — it rules nothing: ${none}\n`);
	}
	const sid = fromEnv() ?? "";
	if (flags["--you-decide"] === true) {
		addDebt(sid, {
			cause: "delegated",
			source: delegatedSource(issue),
			questions: [],
		});
		io.out(
			`The founder handed the choice to you: make it, then record it with \`node ${scriptPath("record-delegated-decision.js")} ${issue} …\`, which pays the choice now owed.\n`,
		);
	}
	for (const d of readOwed(sid)) io.out(`Still owed: ${describeDebt(d)}\n`);
	return 0;
}

const refuseUsage = (faults: readonly string[]): never =>
	io.fail(`refused, nothing written:\n${bulleted(faults)}\n${USAGE}`, 2);

const refuseWrite = (faults: readonly string[]): never =>
	io.fail(`refused, nothing written:\n${bulleted(faults)}`, 2);

function plan(flags: Flags, newKeys: string[], texts: Texts, issue: number) {
	const faults: string[] = [];
	const reg = parseRegister(texts.register, texts.keys);
	const built = buildWrite(flags, newKeys, faults, localDate(new Date(now())));
	faults.push(...buildFaults(flags, reg, built));
	if (faults.length > 0) return refuseUsage(faults);
	const w = planWrite(
		texts,
		built.plan,
		issue,
		reservePastPostedIds(issue, worktreeRoot(), io.trackerOrFail),
	);
	if ("faults" in w) return refuseWrite(w.faults);
	return { ...w, accepts: built.plan.drafts?.[0]?.accepts ?? [] };
}

function buildAcceptedList(root: string, accepts: readonly string[]): string {
	if (accepts.length === 0) return "";
	const found = readDeclines(root).filter((r) => accepts.includes(r.id));
	return `List back what his yes accepted, without asking again, with any finding its **Declined:** block gave no id:\n${bulleted(found.map((r) => `${r.id}: ${r.finding}`))}\n`;
}

function readOrFail<T>(read: () => T): T {
	try {
		return read();
	} catch (e) {
		return io.fail(`${caught(e).message}. Nothing written.`, 1);
	}
}

function runAddTo(flags: Flags, given: string[], issue: number): number {
	const root = worktreeRoot();
	const texts = readOrFail(() => readTexts(root));
	const recordedAt = readOrFail(() => readRecordedAt(root));
	const reg = parseRegister(texts.register, texts.keys);
	const built = buildAddition(flags, given, recordedAt, reg);
	if ("faults" in built) return refuseUsage(built.faults);
	const written = planAddition(texts, built.addition);
	if ("faults" in written) return refuseWrite(written.faults);
	writeTexts(root, written.texts);
	const { ids, as, addTo } = built.addition;
	const what = `${ids.join(", ")} as ${as} by ${addTo}`;
	io.out(`Wrote ${what}.\n`);
	commit({
		root,
		issue,
		written,
		what,
		ledgered: false,
		declinesAccepted: false,
	});
	followThrough({ flags, issue, root, written });
	return 0;
}

function runWrite(flags: Flags, newKeys: string[], issue: number): number {
	const root = worktreeRoot();
	const texts = readOrFail(() => readTexts(root));
	const written = plan(flags, newKeys, texts, issue);
	writeTexts(root, written.texts);
	const { accepts } = written;
	const what = joinPaidIds(written.ids);
	if (accepts.length > 0) {
		const acceptedBy = `${written.ids.join(", ")}, ${localDate(new Date(now()))}`;
		closeDeclines(root, new Map(accepts.map((id) => [id, { acceptedBy }])));
	}
	io.out(`Wrote ${what}.\n${buildAcceptedList(root, accepts)}`);
	const owed = owedFor(flags, issue, false);
	commit({
		root,
		issue,
		written,
		what,
		ledgered: owed !== null && ledgerPayment(owed, what, issue),
		declinesAccepted: accepts.length > 0,
	});
	followThrough({ flags, issue, root, written });
	if (owed) {
		payDebt(owed.sid, owed.want);
		io.out(`Paid: ${describeDebt(owed.debt)}\n`);
	}
	return 0;
}

function main(): number {
	if (process.argv.includes("--delegated"))
		return io.fail(
			`a delegated decision earns no register entry: record it with \`node ${scriptPath("record-delegated-decision.js")} <n> …\`, which gives it an id to anchor the line it governs. ${BINDING_BAR}`,
			2,
		);
	const parsed = parseOrCode(process.argv.slice(2), {
		usage: USAGE,
		flags: FLAGS,
		min: 1,
		max: 1,
	});
	if (typeof parsed === "number") return parsed;
	const issue = parseIssueNumber(parsed.positionals[0] ?? "");
	if (issue === null)
		return io.fail(
			`'${parsed.positionals[0]}' is not an issue number.\n${USAGE}`,
			2,
		);
	const refused = readHomeRefusal(worktreeRoot());
	if (refused !== null) return io.fail(refused, 2);
	const flags: Flags = { ...parsed.flags };
	if (flags["--add-to"] !== undefined) {
		const given = Object.keys({ ...parsed.flags, ...parsed.lists });
		return runAddTo(flags, given, issue);
	}
	if (flags["--none"] !== undefined) return runNone(flags, issue);
	return runWrite(flags, parsed.lists["--new-key"] ?? [], issue);
}

process.exitCode = main();
