import {
	digestOf,
	filingVerdict,
	hasRulingsLine,
	isInert,
	OVERSIZE_ENTRIES,
	OVERSIZE_TOKENS,
	type Register,
	renderInForce,
	unsweptSearch,
} from "./rulings.mts";

const WHOLE_READ_LABELS = ["wayfinder:map", "kind:spec"];

const REVIEW_TITLE =
	"Review the rulings register's whole-set read: the in-force set passed its size limit";

type ReviewFiled = { n: number } | { open: number } | { why: string };
export interface RulingsPorts {
	readRulings: () => Register;
	fileRuleReview: (title: string, body: string) => ReviewFiled;
}
interface RulingsOutcome {
	refusal: string | null;
	said: string;
	warnings: string[];
}
interface Size {
	count: number;
	tokens: number;
}

const buildReviewBody = (whole: Size) => `## What to build

The whole in-force ruling set a map or spec filing prints now holds ${whole.count} entries, about ${whole.tokens} tokens: past the ${OVERSIZE_ENTRIES}-entry or ${OVERSIZE_TOKENS}-token limit (workflow-core#7728).

## Acceptance criteria

- [ ] The whole-set read rule (workflow-core#7511) is re-measured at today's register size, and kept or changed on that measurement.
`;

function reportOversize(ports: RulingsPorts, whole: Size): string {
	const size = `the in-force ruling set holds ${whole.count} entries, about ${whole.tokens} tokens, past the ${OVERSIZE_ENTRIES}-entry or ${OVERSIZE_TOKENS}-token limit`;
	const filed = ports.fileRuleReview(REVIEW_TITLE, buildReviewBody(whole));
	if ("n" in filed)
		return `${size}; filed #${filed.n} to review the read rule.`;
	if ("open" in filed)
		return `${size}; #${filed.open} already reviews the read rule.`;
	return `${size}, and the ticket to review the read rule was not filed (${filed.why}); file it by hand.`;
}

export function buildBodyWithNoneLine(body: string, reg: Register): string {
	if (isInert(reg) || hasRulingsLine(body)) return body;
	return `${body.trimEnd()}\n\nRulings: none — keys checked: ${Object.keys(reg.keys).join(", ")}\n`;
}

export function checkRulingsFiling(
	{
		labels,
		body,
		readDigest,
	}: { labels: readonly string[]; body: string; readDigest?: string },
	ports: RulingsPorts,
): RulingsOutcome {
	const reg = ports.readRulings();
	const out: RulingsOutcome = { refusal: null, said: "", warnings: [] };
	if (isInert(reg)) return out;
	if (labels.some((l) => WHOLE_READ_LABELS.includes(l))) {
		const whole = renderInForce(reg);
		if (whole.oversize) out.warnings.push(reportOversize(ports, whole));
		const digest = digestOf(whole.text);
		if (readDigest !== digest) {
			const search = unsweptSearch(reg);
			out.said = `${whole.text}${search ? `${search}\n` : ""}\n`;
			out.refusal = `a map or spec reads the whole in-force ruling set before its Rulings: line is accepted. Read the set above, write the line against it, and re-run with --rulings-read ${digest}.`;
			return out;
		}
	}
	const verdict = filingVerdict(reg, body);
	out.warnings.push(...verdict.advisories);
	const mark = verdict.match?.watermark ?? null;
	if (verdict.refusals.length > 0)
		out.refusal = `the Rulings: line does not hold against the rulings register:\n${verdict.refusals.map((r) => `  - ${r}`).join("\n")}${mark ? `\n  ${mark}` : ""}`;
	else if (mark) out.warnings.push(mark);
	return out;
}
