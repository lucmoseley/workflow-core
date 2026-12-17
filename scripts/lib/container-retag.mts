import { orFallback } from "./caught.js";
import { type IssueRef, isSameRepo, parseIssueRef } from "./issue-ref.mts";
import { isOpenChild } from "./issue-tree.js";
import { asObject, objectsIn } from "./json-shape.mts";
import { scriptPath } from "./script-path.js";
import { takesLabel } from "./takes-label.js";

export const CONTAINER = takesLabel("children");
export const TRIAGE = takesLabel("triage");
const SPEC = "kind:spec";

export const buildSpecReviewReason = (n: number) =>
	`its every ticket has closed, so /triage reviews its combined commits first (node ${scriptPath("spec-commits.js")} ${n}, adding --since <sha> where an earlier triage comment carries a **Reviewed through:** line), then decides whether it is discharged.`;

export const buildTriageReason = (n: number, labels: string[]) =>
	labels.includes(SPEC)
		? buildSpecReviewReason(n)
		: "its last child has closed, so /triage decides whether it is discharged.";

const isIssue = (k: Record<string, unknown>, ref: IssueRef) => {
	const kid = parseIssueRef(typeof k.url === "string" ? k.url : null);
	return kid?.number === ref.number && isSameRepo(kid.repo, ref.repo);
};

export const hasOpenChild = (
	kids: Record<string, unknown>[],
	justClosed?: IssueRef,
) =>
	kids.some(
		(k) =>
			isOpenChild(k) && (justClosed === undefined || !isIssue(k, justClosed)),
	);

// guess, workflow-core#6537
const CONTAINER_SWEEP_MS = 5 * 60 * 1000;

export function containerSweepGate(cadenceMs = CONTAINER_SWEEP_MS) {
	const sweptAt = new Map<string, number>();
	return (root: string, now: number) => {
		const last = sweptAt.get(root);
		if (last !== undefined && now - last < cadenceMs) return false;
		sweptAt.set(root, now);
		return true;
	};
}

export const buildRetagArgs = (
	n: number,
	from: string,
	to: string,
	repo?: string,
) => [
	"issue",
	"edit",
	String(n),
	...(repo ? ["--repo", repo] : []),
	"--add-label",
	to,
	"--remove-label",
	from,
];

export function buildSweepLine(
	root: string,
	ran: { stdout: string; out: string; failed: string | null },
): string | null {
	const parsed: unknown = orFallback(
		(): unknown => JSON.parse(ran.stdout),
		null,
	);
	const envelope = asObject(parsed) ?? {};
	const moves = objectsIn(envelope.retagged).map(
		(r) => `#${String(r.number)} ${String(r.from)} → ${String(r.to)}`,
	);
	const said = moves.length > 0 ? [`retagged ${moves.join(", ")}`] : [];
	if (ran.failed)
		said.push(
			`${ran.failed}: ${typeof envelope.summary === "string" ? envelope.summary : ran.out.split("\n").pop()}`,
		);
	return said.length > 0 ? `containers in ${root}: ${said.join("; ")}` : null;
}
