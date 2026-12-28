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
import {
	closeDeclines,
	DECLINES_REL,
	isOpen,
	readDeclines,
} from "./lib/declines.mts";
import { readDelegatedIds } from "./lib/delegated-ledger.mts";
import { readText } from "./lib/file-read.js";
import { parseErrLine } from "./lib/gh.js";
import { transcriptPath } from "./lib/hook-message.js";
import { worktreeRoot } from "./lib/host-root.js";
import { type IssueComment, readIssueComments } from "./lib/issue-comments.mts";
import { parseIssueNumber } from "./lib/issue-number.js";
import { localDate } from "./lib/local-date.js";
import { readPostedComments } from "./lib/posted-comments.mts";
import { requiredGroup } from "./lib/regex-group.mts";
import {
	buildRegovernMessage,
	PATH_FLAGS,
	readRegovern,
	resolveRegovern,
} from "./lib/regovern-mode.mts";
import {
	buildRekeyMessage,
	KEY_FLAGS,
	readRekey,
	resolveRekey,
} from "./lib/rekey-mode.mts";
import {
	ACCEPTS_RULE,
	BINDING_BAR,
	byId,
	type Entry,
	isPick,
	loadRegister,
	PICK_RULE,
	PICKS,
	parseRegister,
	type Register,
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
	parseNewKeys,
	flagText as text,
} from "./lib/rulings-cli.mts";
import {
	fileBuild,
	type Outcome,
	type Succession,
	tellAllCiters,
} from "./lib/rulings-follow.mts";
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
	readIdsPaidUnder,
	readOwed,
	readPaidIds,
	readRecordedAt,
	recordPaid,
	type Want,
} from "./lib/rulings-owed.mts";
import { PAID_REL } from "./lib/rulings-paths.mts";
import {
	findRecorded,
	hasUncommitted,
	readRetiredEntries,
	readUncommittedEntries,
	rerunFaults,
} from "./lib/rulings-resume.mts";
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
import { scriptPath } from "./lib/script-path.js";
import { fromEnv } from "./lib/session-id.js";
import { scriptIo } from "./lib/tracker-ops.js";

const SELF = scriptPath("record-ruling.mts");
const USAGE = `usage:
  node ${SELF} <n> [--question <q>] --statement "<text>" --words ${WORDS_KINDS.join("|")} --source "<repo#n Q<q> (<letter>), comment link>" [--pick ${PICKS.join("|")}] [--accepts D<ticket>-<n>[,…]|none] (--keys <key>,… [--new-key "<key>=<synonym>|<synonym>…"]… | --governs <path[#heading]>,… | both) [--supersedes <id>[,<id>…] | --reverses <id>[,<id>…]] [--said "<his message, or a passage of it, word for word>"] [--no-build "<why>" | --build-ticket <n>]
  node ${SELF} <n> --add-to <id of an entry already recorded> (--supersedes | --reverses) <id>[,<id>…] [--said "<his message, or a passage of it, word for word>"] [--no-build "<why>" | --build-ticket <n>]
  node ${SELF} <n> --regovern <id>[,<id>…] [--add-path "<path[#heading]>"]… [--drop-path "<path[#heading]>"]… [--move-path "<path[#heading]> -> <path[#heading]>"]…
  node ${SELF} <n> --rekey <id>[,<id>…] [--add-key <key>]… [--drop-key <key>]… [--new-key "<key>=<synonym>|<synonym>…"]…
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
	"--regovern": "value",
	"--add-path": "list",
	"--drop-path": "list",
	"--move-path": "list",
	"--rekey": "value",
	"--add-key": "list",
	"--drop-key": "list",
	"--no-build": "value",
	"--build-ticket": "value",
	"--none": "value",
	"--you-decide": "boolean",
} as const;

const io = scriptIo("record-ruling");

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

const heldOlds = (reg: Register, retire: Retire | null): Entry[] =>
	(retire?.ids ?? []).flatMap((id) => byId(reg, id) ?? []);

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
	return pickAsked(
		readAskedOnIssue(flags, question), // ruling:R8394-1
		readAskedInChat(question), // ruling:R8394-1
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
): (Built & { addition: Addition; retire: Retire }) | { faults: string[] } {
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
	faults.push(
		...buildFaults(flags, { retire, governs }, heldOlds(reg, retire)),
	);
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

const RERUN =
	"Fix the cause and run the same command again: it does only what is left."; // ruling:R8582-1

interface Commit {
	root: string;
	issue: number;
	paths: readonly string[];
	written: string;
	subject: string;
	body?: string;
}

function commit(c: Commit): Outcome {
	const subject = `${c.subject} (#${c.issue})`;
	if (!hasUncommitted(c.root, c.paths)) {
		io.out("Done already: the commit.\n");
		return "found"; // ruling:R8582-1
	}
	const done = commitRulings(c.root, subject, c.paths, c.body);
	if (!done.ok) return io.fail(halfDone(c.written, done, RERUN), 1);
	io.out(`Committed: ${subject}. ${landHint(c.issue)}\n`);
	return "did";
}

interface Recording {
	flags: Flags;
	issue: number;
	root: string;
	texts: Texts;
	entry: Entry;
	retirement: Succession | null;
	isRerun: boolean;
}

function followThrough(r: Recording): Outcome[] {
	const { flags, issue, root, texts, retirement, isRerun } = r;
	if (!retirement || retirement.olds.length === 0) return [];
	const follow = { io, repo: io.trackerOrFail(), issue, root, isRerun };
	const told = tellAllCiters(follow, retirement);
	const ticket = text(flags, "--build-ticket");
	const noBuild = text(flags, "--no-build");
	if (ticket) io.out(`The build is #${ticket}.\n`);
	else if (noBuild) io.out(`No build ticket: ${noBuild}\n`);
	else return [...told, fileBuild(follow, texts, retirement)];
	return told;
}

const RETIRING_VERB = { superseded: "supersedes", reversed: "reverses" };

const buildRetireLine = (entry: Entry, { ids, as }: Retire) =>
	`${entry.id} ${RETIRING_VERB[as]} ${ids.join(", ")}.`;

const countEntries = (n: number) => (n === 1 ? "an entry" : `${n} entries`);

function readRerunRetirement(
	root: string,
	entry: Entry,
	retire: Retire | null,
): Succession | null {
	if (!retire) return null;
	const ids = (entry.supersedes ?? []).filter((id) => retire.ids.includes(id));
	const rows = readOrFail(() => readRetiredEntries(root, ids));
	const lost = ids.filter((id) => !rows.get(id) && !isDelegated(id));
	if (lost.length > 0)
		return io.fail(
			`git holds no row of ${lost.join(", ")}, which ${entry.id} retired, so its citers and governed files are not known. Nothing written.`,
			1,
		);
	const olds = ids.flatMap((id) => rows.get(id) ?? []);
	return { olds, successor: entry, as: retire.as };
}

function sayUnnamed(entry: Entry, retire: Retire | null): void {
	const unnamed = (entry.supersedes ?? []).filter(
		(id) => !retire?.ids.includes(id),
	);
	if (unnamed.length > 0)
		io.out(
			`Note: ${entry.id} also names ${unnamed.join(", ")}, which this command does not, so nothing was checked for ${unnamed.length > 1 ? "them" : "it"}.\n`,
		);
}

function exitOf(outcomes: readonly Outcome[], { entry, isRerun }: Recording) {
	if (outcomes.includes("failed")) {
		io.warn(`${entry.id} is recorded, but not every step is done. ${RERUN}`);
		return 1;
	}
	if (isRerun && !outcomes.includes("did"))
		io.out(`${entry.id} is recorded in full: nothing was left to do.\n`);
	return 0;
}

function buildFaults(flags: Flags, built: Built, olds: readonly Entry[]) {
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
			...new Set([...olds.flatMap((o) => o.governs), ...built.governs]),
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
	return q ? { question: q } : null;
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
	isPaidAlready = false,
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
		io.out(
			isPaidAlready
				? "Done already: the payment.\n"
				: `Note: this write paid no owed entry (${owed.why}).\n`,
		);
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
		recordPaid(
			{ source: askSource(ask), why, session: sid, issue, check },
			debt,
		);
	const whole =
		debt.cause === "filing" ||
		(debt.cause === "github" && questionsLeft(debt, want).length === 0);
	if (whole)
		recordPaid(
			{
				source: debt.source,
				why,
				session: sid,
				issue,
				...(debt.cause === "filing" ? {} : { check }),
			},
			debt,
		);
	return ask !== undefined || whole;
}

const landHint = (n: number) =>
	`It cites #${n}, so the close waits until it lands through your queue ref (\`node ${scriptPath("session-checkout.js")} land\`).`;

function findWrittenIds({ sid, want, debt }: OwedPayment, issue: number) {
	const root = worktreeRoot();
	const reg = loadRegister(root);
	const asked = "question" in want ? want.question : "";
	const uncommitted = readUncommittedEntries(root, reg, issue).filter((e) => {
		const q = parseQuestion(e.source);
		return !asked || !q || q === asked;
	});
	return new Set([
		...readIdsPaidUnder(sid, debt, want),
		...uncommitted.map((e) => e.id),
	]);
}

const refuseWritten = (ids: ReadonlySet<string>): never =>
	io.fail(
		`this answer's ruling is written already, as ${[...ids].join(", ")}, and its recording stopped part way. Run the command that wrote it again: it does only what is left. Nothing written.`,
		2,
	);

function runNone(flags: Flags, issue: number): number {
	const none = text(flags, "--none");
	if (!none)
		io.fail("--none says why the answer rules nothing. Nothing written.", 2);
	const owed = owedFor(flags, issue, true);
	if (owed) {
		const written = readOrFail(() => findWrittenIds(owed, issue));
		if (written.size > 0) refuseWritten(written); // ruling:R8582-1
		if (ledgerPayment(owed, none, issue))
			commit({
				root: worktreeRoot(),
				issue,
				paths: [PAID_REL],
				written: "the payment",
				subject: `Record that #${issue}'s round rules nothing`,
			});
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
	faults.push(...buildFaults(flags, built, heldOlds(reg, built.retire)));
	if (faults.length > 0) return refuseUsage(faults);
	const w = planWrite(
		texts,
		built.plan,
		issue,
		reservePastPostedIds(issue, worktreeRoot(), io.trackerOrFail),
	);
	return "faults" in w ? refuseWrite(w.faults) : { ...w, retire: built.retire };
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

const retirementOf = (
	entry: Entry,
	retire: Retire | null,
	retired: Written["retired"],
): Succession | null =>
	retire && {
		olds: retired.map((r) => r.old),
		successor: entry,
		as: retire.as,
	};

const entryIn = ({ register, keys }: Texts, id: string): Entry => {
	const entry = byId(parseRegister(register, keys), id);
	return entry ?? io.fail(`the register holds no ${id} after its write`, 1);
};

const isAddedAlready = (reg: Register, { ids, addTo }: Addition) =>
	reg.faults.length === 0 &&
	ids.every((id) => byId(reg, addTo)?.supersedes?.includes(id));

type Start = Pick<Recording, "texts" | "entry" | "retirement" | "isRerun">;

function startAddTo(
	root: string,
	texts: Texts,
	addition: Addition,
	retire: Retire,
): Start {
	const reg = parseRegister(texts.register, texts.keys);
	const { ids, as, addTo } = addition;
	if (isAddedAlready(reg, addition)) {
		const entry = entryIn(texts, addTo);
		const retirement = readRerunRetirement(root, entry, retire);
		return { texts, entry, retirement, isRerun: true }; // ruling:R8582-1
	}
	const written = planAddition(texts, addition);
	if ("faults" in written) return refuseWrite(written.faults);
	writeTexts(root, written.texts);
	io.out(`Wrote ${ids.join(", ")} as ${as} by ${addTo}.\n`);
	const entry = entryIn(written.texts, addTo);
	const retirement = retirementOf(entry, retire, written.retired);
	return { texts: written.texts, entry, retirement, isRerun: false };
}

function runAddTo(flags: Flags, given: string[], issue: number): number {
	const root = worktreeRoot();
	const texts = readOrFail(() => readTexts(root));
	const recordedAt = readOrFail(() => readRecordedAt(root));
	const reg = parseRegister(texts.register, texts.keys);
	const built = buildAddition(flags, given, recordedAt, reg);
	if ("faults" in built) return refuseUsage(built.faults);
	const { addition, retire } = built;
	const start = startAddTo(root, texts, addition, retire);
	const recording: Recording = { ...start, flags, issue, root };
	const { entry, isRerun } = recording;
	if (isRerun) {
		const olds = start.retirement?.olds ?? [];
		const faults = buildFaults(flags, built, olds);
		if (faults.length > 0) return refuseUsage(faults);
	}
	const outcomes = [
		commit({
			root,
			issue,
			paths: writtenPaths(start.texts),
			written: `the register (${buildRetireLine(entry, retire)})`,
			subject: `Record that ${entry.id} ${RETIRING_VERB[retire.as]} ${countEntries(retire.ids.length)}`,
			body: buildRetireLine(entry, retire),
		}),
		...followThrough(recording),
	];
	if (isRerun && outcomes.every((o) => o === "found"))
		return refuseWrite([
			`${entry.id} names ${retire.ids.join(", ")} in supersedes already, and nothing is left to do`,
		]);
	return exitOf(outcomes, recording);
}

interface Refused {
	faults: string[];
}

interface ChangeMode<A extends { ids: string[] }> {
	read: (root: string) => A | Refused;
	resolve: (root: string, texts: Texts, asked: A) => { texts: Texts } | Refused;
	buildMessage: (
		texts: Texts,
		ids: readonly string[],
	) => { subject: string; body: string };
}

function runChange<A extends { ids: string[] }>(
	mode: ChangeMode<A>,
	issue: number,
): number {
	const root = worktreeRoot();
	const asked = readOrFail(() => mode.read(root));
	if ("faults" in asked) return refuseUsage(asked.faults);
	const texts = readOrFail(() => readTexts(root));
	const resolved = readOrFail(() => mode.resolve(root, texts, asked));
	if ("faults" in resolved) return refuseWrite(resolved.faults);
	writeTexts(root, resolved.texts);
	const message = mode.buildMessage(resolved.texts, asked.ids);
	io.out(`${message.body}\n`);
	commit({
		root,
		issue,
		paths: writtenPaths(texts),
		written: "the register",
		...message,
	});
	return 0;
}

function startRerun(
	flags: Flags,
	root: string,
	texts: Texts,
	entry: Entry,
): Start & { retire: Retire | null } {
	const faults: string[] = [];
	const retire = retireOf(flags, faults);
	const pick = text(flags, "--pick");
	const governs = governsList(flags, root, faults);
	faults.push(
		...rerunFaults(entry, {
			wordsKind: text(flags, "--words"),
			...(isPick(pick) ? { pick } : {}),
			...(flags["--accepts"] === undefined
				? {}
				: { accepts: parseAccepts(text(flags, "--accepts"), faults) }),
			keys: flagList(flags, "--keys"),
			governs,
			supersedes: retire?.ids ?? [],
		}),
	);
	if (faults.length > 0) return refuseWrite(faults);
	const retirement = readRerunRetirement(root, entry, retire);
	const olds = retirement?.olds ?? [];
	const unbuilt = buildFaults(flags, { retire, governs }, olds);
	if (unbuilt.length > 0) return refuseUsage(unbuilt);
	io.out(
		`${entry.id} is in the register already: doing only what is left of its recording.\n`,
	);
	sayUnnamed(entry, retire);
	return { texts, entry, retirement, retire, isRerun: true };
}

function startWrite(
	flags: Flags,
	newKeys: string[],
	issue: number,
	root: string,
): Start & { retire: Retire | null } {
	const texts = readOrFail(() => readTexts(root));
	const reg = parseRegister(texts.register, texts.keys);
	const draft = {
		source: text(flags, "--source"),
		statement: text(flags, "--statement"),
	};
	const recorded =
		reg.faults.length === 0 ? findRecorded(reg, issue, draft) : undefined;
	if (recorded) return startRerun(flags, root, texts, recorded); // ruling:R8582-1
	const { retire, ...written } = plan(flags, newKeys, texts, issue);
	writeTexts(root, written.texts);
	const id = joinPaidIds(written.ids);
	io.out(`Wrote ${id}.\n`);
	const entry = entryIn(written.texts, id);
	const retirement = retirementOf(entry, retire, written.retired);
	return { texts: written.texts, entry, retirement, retire, isRerun: false };
}

function acceptDeclines(root: string, { id, date, accepts = [] }: Entry) {
	if (accepts.length === 0) return;
	const open = readDeclines(root).filter(
		(r) => accepts.includes(r.id) && isOpen(r),
	);
	const closing = { acceptedBy: `${id}, ${date}` };
	if (open.length > 0)
		closeDeclines(root, new Map(open.map((r) => [r.id, closing])));
	io.out(buildAcceptedList(root, accepts));
}

function runWrite(flags: Flags, newKeys: string[], issue: number): 0 | 1 {
	const root = worktreeRoot();
	const { retire, ...start } = startWrite(flags, newKeys, issue, root);
	const recording: Recording = { ...start, flags, issue, root };
	const { entry, texts } = recording;
	acceptDeclines(root, entry);
	const isPaid = () => readPaidIds(root).has(entry.id);
	const owed = owedFor(flags, issue, false, isPaid());
	if (owed) ledgerPayment(owed, entry.id, issue);
	const outcomes = [
		commit({
			root,
			issue,
			paths: [
				...writtenPaths(texts),
				...(isPaid() ? [PAID_REL] : []),
				...(entry.accepts?.length ? [DECLINES_REL] : []),
			],
			written: `the register (${entry.id})`,
			subject: `Record ${entry.id} in the rulings register`,
			...(retire ? { body: buildRetireLine(entry, retire) } : {}),
		}),
		...followThrough(recording),
	];
	if (owed) {
		payDebt(owed.sid, owed.want);
		io.out(`Paid: ${describeDebt(owed.debt)}\n`);
		outcomes.push("did");
	}
	return exitOf(outcomes, recording);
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
	if (flags["--regovern"] !== undefined)
		return runChange(
			{
				read: (root) => readRegovern(root, flags, parsed.lists),
				resolve: resolveRegovern, // ruling:R8582-2
				buildMessage: buildRegovernMessage,
			},
			issue,
		);
	if (flags["--rekey"] !== undefined)
		return runChange(
			{
				read: () => readRekey(flags, parsed.lists),
				resolve: resolveRekey,
				buildMessage: buildRekeyMessage,
			},
			issue,
		);
	const strays = [
		["--regovern", PATH_FLAGS],
		["--rekey", KEY_FLAGS],
	] as const;
	for (const [mode, modeFlags] of strays) {
		const stray = modeFlags.filter((f) => parsed.lists[f] !== undefined);
		if (stray.length > 0)
			return refuseUsage([`${stray.join(", ")} apply only to ${mode}`]);
	}
	if (flags["--add-to"] !== undefined) {
		const given = Object.keys({ ...parsed.flags, ...parsed.lists });
		return runAddTo(flags, given, issue);
	}
	if (flags["--none"] !== undefined) return runNone(flags, issue);
	return runWrite(flags, parsed.lists["--new-key"] ?? [], issue);
}

process.exitCode = main();
