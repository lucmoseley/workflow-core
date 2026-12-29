import {
	ACCEPTS_RULE,
	BINDING_BAR,
	PICK_RULE,
	PICKS,
	WORDS_KINDS,
	WORDS_RULE,
} from "./rulings.mts";
import { type Debt, describeDebt } from "./rulings-owed.mts";
import { STATEMENT_HINT } from "./rulings-paths.mts";
import { scriptPath } from "./script-path.js";

export function owedReason(debts: readonly Debt[]): string {
	if (debts.length === 0) return "";
	const record = `node ${scriptPath("record-ruling.mts")} <n>`;
	return `The founder answered, and the rulings register is owed an entry before this turn ends: ${debts.map(describeDebt).join("; ")}. ${BINDING_BAR} Record each answered question: \`${record} --question <q> --statement "${STATEMENT_HINT}" --words ${WORDS_KINDS.join("|")} --source "<repo#n Q<q> (<letter>)>"\` (an accepted option adds --pick ${PICKS.join("|")}, and one approving a render, page or artefact adds --accepts D<ticket>-<n>[,…]|none; every entry carries --keys, --governs or both; add --supersedes or --reverses as the ruling needs). ${WORDS_RULE} ${PICK_RULE} ${ACCEPTS_RULE} An accepted-option statement is the option's opening sentence, rewritten to stand alone where it does not. A ticket filed from his words is paid by a write on that ticket with no --question, \`--source "<repo>#<n>"\`, for the rule his quoted words set, or by \`${record} --none "<why>"\` where they set none. Where his answer rules nothing — a question back, "pause", a resume — pay it with \`${record} --question <q> --none "<why>"\`; a "you decide" pays with --none --you-decide, which leaves the choice owed until \`node ${scriptPath("record-delegated-decision.js")} <n>\` records the decision you make.`;
}
