#!/usr/bin/env node
// #7728
import { caught } from "./lib/caught.js";
import { parseOrCode } from "./lib/cli-args.js";
import { now } from "./lib/clock.js";
import { readHomeRefusal } from "./lib/commit-home.mts";
import { fileThrough, readFilerOutcome } from "./lib/file-through.js";
import { gh, ghIssueListAll, parseErrLine } from "./lib/gh.js";
import { worktreeRoot } from "./lib/host-root.js";
import { parseIssueNumber } from "./lib/issue-number.js";
import { objectsIn } from "./lib/json-shape.mts";
import { localDate } from "./lib/local-date.js";
import {
	byId,
	citedIds,
	describeEntry,
	type Entry,
	filingVerdict,
	parseRegister,
	WORDS_KINDS,
} from "./lib/rulings.mts";
import {
	bulleted,
	commitRulings,
	type Flags,
	flagList,
	halfDone,
	flagText as text,
} from "./lib/rulings-cli.mts";
import { reserveIds } from "./lib/rulings-mint.mts";
import {
	addDebt,
	askSource,
	type Debt,
	delegatedSource,
	describeDebt,
	findDebt,
	owedDebt,
	payDebt,
	questionsLeft,
	readOwed,
	recordPaid,
	type Want,
} from "./lib/rulings-owed.mts";
import { ID, ID_FORM, PAID_REL } from "./lib/rulings-paths.mts";
import {
	type Draft,
	type Plan,
	planWrite,
	REGISTER_PATHS,
	readTexts,
	type Texts,
	type Written,
	writeTexts,
} from "./lib/rulings-write.mts";
import { buildScriptFilerArgv } from "./lib/script-filer-argv.js";
import { scriptPath } from "./lib/script-path.js";
import { fromEnv } from "./lib/session-id.js";
import { takesLabel } from "./lib/takes-label.js";
import { scriptIo } from "./lib/tracker-ops.js";

const SELF = scriptPath("record-ruling.mts");
const USAGE = `usage:
  node ${SELF} <n> [--question <q>] --statement "<text>" --words ${WORDS_KINDS.join("|")} --source "<repo#n Q<q> (<letter>), comment link>" [--verbatim "<his words>"] [--class binding|evidence] [--means "<the means, as evidence>"] [--keys <key>,…] [--new-key "<key>=<synonym>|<synonym>…"]… [--governs <path[#heading]>,…] [--supersedes <id> | --reverses <id>] [--no-build "<why>" | --build-ticket <n>]
  node ${SELF} <n> --delegated <ledger comment link> --statement "<the decision taken>" --governs <path[#heading]>,… [--supersedes <id>] [--no-build "<why>" | --build-ticket <n>]
  node ${SELF} <n> [--question <q>] --none "<why the answer rules nothing>" [--you-decide]
  node ${SELF} <n> --question <q> --confirm <id>,… [--class-of <id>=binding|evidence,…] [--reject <id>,…]`;

const FLAGS = {
	"--question": "value",
	"--statement": "value",
	"--words": "value",
	"--source": "value",
	"--verbatim": "value",
	"--class": "value",
	"--means": "value",
	"--keys": "value",
	"--new-key": "list",
	"--governs": "value",
	"--supersedes": "value",
	"--reverses": "value",
	"--no-build": "value",
	"--build-ticket": "value",
	"--delegated": "value",
	"--none": "value",
	"--you-decide": "boolean",
	"--confirm": "value",
	"--class-of": "value",
	"--reject": "value",
} as const;

const io = scriptIo("record-ruling");

const idsOf = (flags: Flags, f: string, faults: string[]) => {
	const ids = flagList(flags, f);
	for (const id of ids)
		if (!ID.test(id)) faults.push(`${f}: ${id} is not an entry id ${ID_FORM}`);
	return ids;
};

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
	id: string;
	as: "superseded" | "reversed";
}

function retireOf(flags: Flags, faults: string[]): Retire | null {
	const sup = text(flags, "--supersedes");
	const rev = text(flags, "--reverses");
	if (sup && rev) faults.push("give --supersedes or --reverses, not both");
	const id = sup || rev;
	if (!id) return null;
	if (!ID.test(id)) faults.push(`${id} is not an entry id ${ID_FORM}`);
	return { id, as: sup ? "superseded" : "reversed" };
}

interface Built {
	plan: Plan;
	retire: Retire | null;
	pending: boolean;
}

function rulingDrafts(flags: Flags, faults: string[], today: string): Draft[] {
	const words = text(flags, "--words");
	if (!WORDS_KINDS.includes(words))
		faults.push(`--words must be one of ${WORDS_KINDS.join(", ")}`);
	const cls = text(flags, "--class") || "binding";
	if (cls !== "binding" && cls !== "evidence")
		faults.push("--class must be binding or evidence");
	const means = text(flags, "--means");
	if (means && cls === "evidence")
		faults.push(
			"--means splits a ruling into a binding goal and an evidence means, so the goal's --class is binding",
		);
	const verbatim = text(flags, "--verbatim");
	const shared = {
		kind: "ruling" as const,
		wordsKind: words,
		...(verbatim ? { verbatim } : {}),
		confirmed: false,
		source: text(flags, "--source"),
		date: today,
		governs: flagList(flags, "--governs"),
		keys: flagList(flags, "--keys"),
	};
	const goal: Draft = {
		...shared,
		class: cls as Draft["class"],
		statement: text(flags, "--statement"),
	};
	return means
		? [goal, { ...shared, class: "evidence", statement: means }]
		: [goal];
}

function delegatedDraft(flags: Flags, faults: string[], today: string): Draft {
	for (const f of ["--words", "--class", "--means", "--keys", "--new-key"])
		if (flags[f] !== undefined)
			faults.push(
				`${f} does not apply to a delegated entry: it is evidence, with no keys`,
			);
	const governs = flagList(flags, "--governs");
	if (governs.length === 0)
		faults.push(
			"a delegated entry names the paths it sets in --governs; one that sets no file's content stays in the ledger alone",
		);
	return {
		kind: "delegated",
		class: "evidence",
		statement: text(flags, "--statement"),
		confirmed: true,
		source: text(flags, "--delegated"),
		date: today,
		governs,
		keys: [],
	};
}

function owesFounder(flags: Flags): boolean {
	const sid = fromEnv();
	if (!sid) return false;
	const want = wantOf(flags);
	return want !== null && findDebt(readOwed(sid), want) !== undefined;
}

function buildWrite(
	flags: Flags,
	newKeys: string[],
	faults: string[],
	today: string,
): Built {
	const delegated = flags["--delegated"] !== undefined;
	const retire = retireOf(flags, faults);
	const draft = delegated
		? [delegatedDraft(flags, faults, today)]
		: rulingDrafts(flags, faults, today);
	for (const f of ["--statement", delegated ? "--delegated" : "--source"])
		if (!text(flags, f)) faults.push(`${f} is missing or empty`);
	const pending = retire !== null && text(flags, "--words") === "founder-prose";
	if (pending) for (const d of draft) d.status = "pending";
	const byFounder = !delegated && owesFounder(flags);
	return {
		plan: {
			drafts: draft,
			newKeys: parseNewKeys(newKeys, faults),
			...(retire ? { retire: { ...retire, byFounder } } : {}),
		},
		retire,
		pending,
	};
}

function buildConfirm(flags: Flags, faults: string[]): Plan {
	const confirm = idsOf(flags, "--confirm", faults);
	const reject = idsOf(flags, "--reject", faults);
	const classes: Record<string, Entry["class"]> = {};
	for (const pair of flagList(flags, "--class-of")) {
		const [id = "", cls = ""] = pair.split("=").map((s) => s.trim());
		if (!ID.test(id) || (cls !== "binding" && cls !== "evidence"))
			faults.push(
				`--class-of ${pair} must be <id>=binding|evidence, an <id> being ${ID_FORM}`,
			);
		else classes[id] = cls;
	}
	return { confirm, reject, classes };
}

interface Commit {
	root: string;
	issue: number;
	written: Written;
	what: string;
	ledgered: boolean;
}

function commit({ root, issue, written, what, ledgered }: Commit): void {
	const subject = `Record ${what} in the rulings register (#${issue})`;
	const paths = ledgered ? [...REGISTER_PATHS, PAID_REL] : REGISTER_PATHS;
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
	const body = `**Ruling replaced:** this issue's \`Rulings:\` line cites ${old.id}, which is now ${as}. Its successor is ${describeEntry(successor)}. Cite ${successor.id} in its place, and re-check the work against it.\n`;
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

function buildTicketBody(
	texts: Texts,
	n: number,
	{ old, successor, as }: Retired,
) {
	const paths = [...new Set([...old.governs, ...successor.governs])];
	const draft = (cited: string[]) => `## What to build

${describeEntry(old)} is ${as} by ${successor.id}, recorded on #${n}. Bring every file ${old.id} governed into line with ${successor.id}: "${successor.statement}".

## Acceptance criteria

- [ ] Each governed path below honours ${successor.id}, and its commit names it on a \`Rulings:\` trailer.

Rulings: ${cited.join(", ")}
Paths: ${paths.join(", ")}${successor.keys.length > 0 ? `\nKeys: ${successor.keys.join(", ")}` : ""}
`;
	const reg = parseRegister(texts.register, texts.keys);
	const required = filingVerdict(reg, draft([successor.id])).match?.required;
	const ids = [
		successor.id,
		...(required ?? []).map((e) => e.id).filter((id) => id !== successor.id),
	];
	return draft(ids);
}

function fileBuild(texts: Texts, n: number, r: Retired, root: string): void {
	const { old, successor } = r;
	const run = fileThrough(
		buildScriptFilerArgv({
			title: `Bring ${old.id}'s governed files into line with ${successor.id}`,
			labels: [takesLabel("implement")],
			placement: {
				standalone: `builds the change ${successor.id} makes to ${old.id}, recorded on #${n}`,
			},
			origin: "founder",
		}),
		buildTicketBody(texts, n, r),
		root,
	);
	const outcome = readFilerOutcome(run);
	if ("why" in outcome)
		io.warn(
			`the build ticket for ${successor.id} was not filed (${outcome.why}). File a takes:implement ticket whose Rulings: line names ${successor.id}.`,
		);
	else
		io.out(
			`Filed #${outcome.n}: brings ${old.id}'s files into line with ${successor.id}.\n`,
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
	for (const r of written.retired) {
		tellCiters(repo, r);
		if (ticket) io.out(`The build is #${ticket}.\n`);
		else if (noBuild) io.out(`No build ticket: ${noBuild}\n`);
		else fileBuild(written.texts, issue, r, root);
	}
}

function buildFaults(flags: Flags, texts: Texts, retire: Retire | null) {
	const faults: string[] = [];
	const noBuild = text(flags, "--no-build");
	const ticket = text(flags, "--build-ticket");
	if ((noBuild || ticket) && !retire && flags["--confirm"] === undefined)
		faults.push(
			"--no-build and --build-ticket apply only to a supersession, a reversal or a confirmation",
		);
	if (noBuild && ticket)
		faults.push("give --no-build or --build-ticket, not both");
	if (ticket && parseIssueNumber(ticket) === null)
		faults.push(`--build-ticket ${ticket} is not an issue number`);
	if (noBuild && retire) {
		const old = byId(parseRegister(texts.register, texts.keys), retire.id);
		const governs = [...(old?.governs ?? []), ...flagList(flags, "--governs")];
		if (governs.length > 0)
			faults.push(
				`--no-build applies only where the entries govern no paths; these govern ${governs.join(", ")}, so a build ticket is filed`,
			);
	}
	return faults;
}

function wantOf(flags: Flags): Want | null {
	const q = text(flags, "--question").replace(/^Q/i, "");
	if (q) return { question: q };
	const proseRetire =
		text(flags, "--words") === "founder-prose" &&
		(flags["--supersedes"] !== undefined || flags["--reverses"] !== undefined);
	return flags["--none"] !== undefined || proseRetire
		? { cause: "reversal" }
		: null;
}

interface OwedPayment {
	sid: string;
	want: Want;
	debt: Debt;
}

function owedFor(flags: Flags, mustPay: boolean): OwedPayment | null {
	const sid = fromEnv();
	const want = flags["--delegated"] === undefined ? wantOf(flags) : null;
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

function ledgerPayment({ debt, want, sid }: OwedPayment, why: string) {
	const ask = "question" in want ? debt.asks?.[want.question] : undefined;
	if (ask) recordPaid({ source: askSource(ask), why, session: sid });
	const whole =
		debt.cause === "github" && questionsLeft(debt, want).length === 0;
	if (whole) recordPaid({ source: debt.source, why, session: sid });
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
	const owed = owedFor(flags, true);
	if (owed) {
		if (ledgerPayment(owed, none)) commitPaid(issue);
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

function report(built: Built, written: Written, confirming: boolean): string {
	const confirm = built.plan.confirm ?? [];
	const reject = built.plan.reject ?? [];
	if (confirming)
		return `Confirmed ${confirm.join(", ") || "nothing"}${reject.length > 0 ? `; rejected ${reject.join(", ")}` : ""}.\n`;
	return `Wrote ${written.ids.join(", ")}${built.pending ? ` as pending: ${built.retire?.id} keeps binding until the founder confirms it in a one-option round` : ""}.\n`;
}

function plan(flags: Flags, newKeys: string[], texts: Texts, issue: number) {
	const confirming =
		flags["--confirm"] !== undefined || flags["--reject"] !== undefined;
	const faults: string[] = [];
	const built: Built = confirming
		? { plan: buildConfirm(flags, faults), retire: null, pending: false }
		: buildWrite(flags, newKeys, faults, localDate(new Date(now())));
	if (confirming && !owesFounder(flags))
		faults.push(
			"--confirm and --reject record his answer: name the owed round or GitHub question it answers with --question <q>",
		);
	faults.push(...buildFaults(flags, texts, built.retire));
	if (faults.length > 0)
		io.fail(`refused, nothing written:\n${bulleted(faults)}\n${USAGE}`, 2);
	const w = planWrite(
		texts,
		built.plan,
		issue,
		reserveIds(issue, worktreeRoot()),
	);
	if ("faults" in w)
		return io.fail(`refused, nothing written:\n${bulleted(w.faults)}`, 2);
	return { built, written: w, confirming };
}

function runWrite(flags: Flags, newKeys: string[], issue: number): number {
	const root = worktreeRoot();
	let texts: Texts;
	try {
		texts = readTexts(root);
	} catch (e) {
		return io.fail(`${caught(e).message}. Nothing written.`, 1);
	}
	const { built, written, confirming } = plan(flags, newKeys, texts, issue);
	writeTexts(root, written.texts);
	const what = confirming
		? `confirmation of ${[...(built.plan.confirm ?? []), ...(built.plan.reject ?? [])].join(", ")}`
		: written.ids.join(", ");
	io.out(report(built, written, confirming));
	const owed = owedFor(flags, false);
	commit({
		root,
		issue,
		written,
		what,
		ledgered: owed !== null && ledgerPayment(owed, what),
	});
	followThrough({ flags, issue, root, written });
	if (owed) {
		payDebt(owed.sid, owed.want);
		io.out(`Paid: ${describeDebt(owed.debt)}\n`);
	}
	if (!confirming && built.plan.drafts?.some((d) => !d.confirmed))
		io.out(
			`Put ${written.ids.join(", ")} to the founder as one lettered confirmation option in the next round he answers — statement, class${Object.keys(built.plan.newKeys ?? {}).length > 0 ? " and new key" : ""} — and record his answer with --confirm.\n`,
		);
	return 0;
}

function main(): number {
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
	const refused = readHomeRefusal(worktreeRoot(), "rulings files");
	if (refused !== null) return io.fail(refused, 2);
	const flags: Flags = { ...parsed.flags };
	if (flags["--none"] !== undefined) return runNone(flags, issue);
	return runWrite(flags, parsed.lists["--new-key"] ?? [], issue);
}

process.exitCode = main();
