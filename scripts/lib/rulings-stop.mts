import { escapeRe } from "./regex-group.mts";
import { splitQuestions } from "./round-marker.js";
import { describeEntry, type Register } from "./rulings.mts";
import { type Debt, describeDebt } from "./rulings-owed.mts";
import { scriptPath } from "./script-path.js";

export function owedReason(debts: readonly Debt[]): string {
	if (debts.length === 0) return "";
	const record = `node ${scriptPath("record-ruling.mts")} <n>`;
	return `The founder answered, and the rulings register is owed an entry before this turn ends: ${debts.map(describeDebt).join("; ")}. Record each answered question: \`${record} --question <q> --statement "<his words or the option he took>" --words founder-words|accepted-option|founder-prose --source "<repo#n Q<q> (<letter>)>"\` (add --keys, --governs, --class, --means, --supersedes or --reverses as the ruling needs). Where his answer rules nothing — a question back, "pause", a resume — pay it with \`${record} --question <q> --none "<why>"\`; a "you decide" pays with --none --you-decide, which leaves the choice owed until \`node ${scriptPath("record-delegated-decision.js")} <n>\` records the decision you make. Answering a confirmation option is recorded with \`${record} --question <q> --confirm <id>,…\`.`;
}

export function confirmReason(reg: Register, message: string): string {
	const blocks = splitQuestions(message);
	if (blocks.length === 0 || reg.faults.length > 0) return "";
	const asked = blocks.map((b) => b.lines.join("\n")).join("\n");
	const unasked = reg.entries.filter(
		(e) =>
			!e.confirmed &&
			(e.status === "in-force" || e.status === "pending") &&
			!new RegExp(`\\b${escapeRe(e.id)}\\b`).test(asked),
	);
	if (unasked.length === 0) return "";
	return `The rulings register holds entries the founder has not confirmed, and this round does not put them to him. Add one lettered option asking him to confirm each — its statement as written, its class (binding or evidence), any new subject key, and for a pending entry the ruling it would replace — naming each id:\n${unasked.map((e) => `  ${describeEntry(e)}${e.status === "pending" && e.replaces ? ` [pending: would make ${e.replaces.id} ${e.replaces.as}]` : ""}`).join("\n")}\nRecord his answer with \`node ${scriptPath("record-ruling.mts")} <n> --confirm <id>,… [--class-of <id>=evidence] [--reject <id>]\`.`;
}
