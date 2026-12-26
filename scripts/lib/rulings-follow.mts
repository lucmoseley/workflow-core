import { fileThrough, readFilerOutcome } from "./file-through.js";
import {
	gh,
	ghIssueListAll,
	ghIssuesUpdatedSince,
	parseErrLine,
	SINCE_SKEW_MS,
} from "./gh.js";
import { readIssueComments } from "./issue-comments.mts";
import { objectsIn } from "./json-shape.mts";
import {
	citedIds,
	describeEntry,
	type Entry,
	parseRegister,
	requiredFor,
} from "./rulings.mts";
import { buildKeysLine, buildPathsLine } from "./rulings-lines.mts";
import { payDebt } from "./rulings-owed.mts";
import type { Texts, Written } from "./rulings-write.mts";
import { buildScriptFilerArgv } from "./script-filer-argv.js";
import { fromEnv } from "./session-id.js";
import { takesLabel } from "./takes-label.js";
import type { scriptIo } from "./tracker-ops.js";

export type Outcome = "did" | "found" | "failed";

type Io = Pick<ReturnType<typeof scriptIo>, "out" | "warn">;

interface Follow {
	io: Io;
	repo: string;
	issue: number;
	root: string;
	isRerun: boolean;
}

type RetiredEntry = Written["retired"][number];

export interface Succession {
	olds: Entry[];
	successor: Entry;
	as: RetiredEntry["as"];
}

function readCiters(repo: string, old: string): number[] {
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

const NOTICE = "**Ruling replaced:**";

const buildCitesLine = (old: Entry) =>
	`this issue's \`Rulings:\` line cites ${old.id}, which is now`;

const buildSuccessorLine = (successor: Entry) =>
	`Its successor is ${successor.id} `;

const buildNotice = ({ old, successor, as }: RetiredEntry) =>
	`${NOTICE} ${buildCitesLine(old)} ${as} and deleted from the register. Its successor is ${describeEntry(successor)}. Cite ${successor.id} in its place, and re-check the work against it.\n`;

const isTold = (
	repo: string,
	number: number,
	{ old, successor }: RetiredEntry,
) =>
	readIssueComments(repo, number).some(({ body }) =>
		[NOTICE, buildCitesLine(old), buildSuccessorLine(successor)].every((s) =>
			body.includes(s),
		),
	);

function tellCiter(
	follow: Follow,
	number: number,
	retired: RetiredEntry,
): Outcome {
	const { io, repo, isRerun } = follow;
	const { old, successor } = retired;
	try {
		const isDone = isRerun && isTold(repo, number, retired); // ruling:R8582-1
		if (isDone) {
			io.out(`Done already: #${number} was told of ${successor.id}.\n`); // ruling:R8582-1
			return "found";
		}
		gh(
			["issue", "comment", String(number), "--repo", repo, "--body-file", "-"],
			{ input: buildNotice(retired), stdio: ["pipe", "pipe", "pipe"] },
		);
	} catch (e) {
		io.warn(
			`#${number} cites ${old.id}, but was not told its successor is ${successor.id} (${parseErrLine(e)}).`,
		);
		return "failed";
	}
	io.out(
		`#${number} cites ${old.id}: told its successor is ${successor.id}.\n`,
	);
	return "did";
}

function tellCiters(follow: Follow, retired: RetiredEntry): Outcome[] {
	const { io, repo, isRerun } = follow;
	const { old, successor } = retired;
	let found: number[];
	try {
		found = readCiters(repo, old.id);
	} catch (e) {
		io.warn(
			`the open issues citing ${old.id} were not searched (${parseErrLine(e)}), so none was told its successor is ${successor.id}.`,
		);
		return ["failed"];
	}
	if (found.length === 0 && !isRerun)
		io.out(`No open issue cites ${old.id}.\n`);
	return found.map((number) => tellCiter(follow, number, retired));
}

const oldIdsOf = ({ olds }: Succession) => olds.map((o) => o.id).join(", ");

function buildTicketBody(texts: Texts, n: number, retirement: Succession) {
	const { olds, successor, as } = retirement;
	const oldIds = oldIdsOf(retirement);
	const paths = [
		...new Set([...olds.flatMap((o) => o.governs), ...successor.governs]),
	];
	const draft = (cited: string[]) => `## What to build

${olds.map(describeEntry).join("; ")} ${olds.length > 1 ? "are" : "is"} ${as} by ${successor.id}, recorded on #${n}. Bring every file ${oldIds} governed into line with ${successor.id}: "${successor.statement}".

## Acceptance criteria

- [ ] Each governed path below honours ${successor.id}.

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

function findFiled(repo: string, title: string, date: string) {
	const recorded = new Date(`${date}T00:00:00`).getTime();
	const since = new Date(recorded - SINCE_SKEW_MS).toISOString();
	return ghIssuesUpdatedSince(repo, since).find((i) => i.title === title)
		?.number;
}

function payFiling(repo: string, issue: number): void {
	const sid = fromEnv();
	if (sid) payDebt(sid, { cause: "filing", repo, issue });
}

export function fileBuild(
	follow: Follow,
	texts: Texts,
	retirement: Succession,
): Outcome {
	const { io, repo, issue, root, isRerun } = follow;
	const { successor } = retirement;
	const oldIds = oldIdsOf(retirement);
	const title = `Bring ${oldIds}'s governed files into line with ${successor.id}`;
	const failed = (why: string): "failed" => {
		io.warn(`the build ticket for ${successor.id} was not filed (${why}).`);
		return "failed";
	};
	if (isRerun)
		try {
			const filed = findFiled(repo, title, successor.date);
			if (typeof filed === "number") {
				payFiling(repo, filed);
				io.out(`Done already: the build ticket is #${filed}.\n`);
				return "found"; // ruling:R8582-1
			}
		} catch (e) {
			return failed(`${repo}'s issues were not read: ${parseErrLine(e)}`);
		}
	const outcome = readFilerOutcome(
		fileThrough(
			buildScriptFilerArgv({
				title,
				labels: [takesLabel("implement")],
				placement: {
					standalone: `builds the change ${successor.id} makes to ${oldIds}, recorded on #${issue}`,
				},
				origin: "founder",
			}),
			buildTicketBody(texts, issue, retirement),
			root,
		),
	);
	if ("why" in outcome) return failed(outcome.why);
	payFiling(repo, outcome.n);
	io.out(
		`Filed #${outcome.n}: brings ${oldIds}'s files into line with ${successor.id}.\n`,
	);
	return "did";
}

export const tellAllCiters = (follow: Follow, retirement: Succession) =>
	retirement.olds.flatMap((old) =>
		tellCiters(follow, {
			old,
			successor: retirement.successor,
			as: retirement.as,
		}),
	);
