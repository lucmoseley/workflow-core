import {
	digestOf,
	filingVerdict,
	hasRulingsLine,
	isInert,
	keysToDeclare,
	OVERSIZE_TOKENS,
	type Register,
	renderInForce,
	requiredFor,
} from "./rulings.mts";
import { buildKeysLine, dropKeysLines } from "./rulings-lines.mts";

const WHOLE_READ_LABELS = ["wayfinder:map", "kind:spec"];

const REVIEW_TITLE =
	"Review the rulings register's whole-set read: the in-force set passed its size limit";

type ReviewFiled =
	| { n: number }
	| { open: number }
	| { logged: { fingerprint: string; sighting: number } }
	| { why: string };
export interface RulingsPorts {
	readRulings: () => Register;
	fileRuleReview: (title: string, body: string) => ReviewFiled;
	writeRulingsSet: (text: string, digest: string) => string;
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

The whole in-force ruling set a map or spec filing writes to a file now holds ${whole.count} entries, about ${whole.tokens} tokens: past the ${OVERSIZE_TOKENS}-token limit (#7936).

## Acceptance criteria

- [ ] The whole-set read rule (#7511) is re-measured at today's register size, and kept or changed on that measurement.
`;

function reportOversize(ports: RulingsPorts, whole: Size): string {
	const size = `the in-force ruling set holds ${whole.count} entries, about ${whole.tokens} tokens, past the ${OVERSIZE_TOKENS}-token limit`;
	const filed = ports.fileRuleReview(REVIEW_TITLE, buildReviewBody(whole));
	if ("n" in filed)
		return `${size}; filed #${filed.n} to review the read rule.`;
	if ("open" in filed)
		return `${size}; #${filed.open} already reviews the read rule.`;
	if ("logged" in filed)
		return `${size}; its review is logged in the findings log, which promotes it to a ticket on its third sighting (\`${filed.logged.fingerprint}\`, sighting ${filed.logged.sighting}).`;
	return `${size}, and the ticket to review the read rule was not filed (${filed.why}); file it by hand.`;
}

export function buildBodyWithNoneLine(body: string, reg: Register): string {
	if (isInert(reg) || hasRulingsLine(body)) return body;
	return `${body.trimEnd()}\n\nRulings: none — keys checked: ${Object.keys(reg.keys).join(", ")}\n`;
}

export function buildBodyWithRulingsLine(body: string, reg: Register): string {
	if (isInert(reg) || hasRulingsLine(body)) return body;
	const keys = keysToDeclare(reg, body);
	const keyed = `${dropKeysLines(body).trimEnd()}\n${keys.length > 0 ? `\n${buildKeysLine(keys)}\n` : ""}`;
	const ids = requiredFor(reg, keyed).map((e) => e.id);
	if (ids.length === 0) return buildBodyWithNoneLine(keyed, reg);
	return `${keyed.trimEnd()}\n\nRulings: ${ids.join(", ")}\n`;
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
			const file = ports.writeRulingsSet(whole.text, digest);
			out.said = `The ${whole.count} in-force ruling(s) are in ${file}. Dispatch one fresh read-only subagent with that file and the draft body, and never read the file yourself; it returns the ids whose statement the draft's subject touches, each with a one-clause reason, or none. Write the Rulings: line from its answer.\n`;
			out.refusal = `a map or spec reads the whole in-force ruling set before its Rulings: line is accepted. Re-run with --rulings-read ${digest} once the subagent has read it.`;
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
