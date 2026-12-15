import { caught } from "./caught.js";
import { type Citation, parseCitations } from "./cited-issues.js";
import { waivedCheckLines } from "./issue-gate.js";
import { scriptPath } from "./script-path.js";
import { criteriaSection, taskItems } from "./ticket-criteria.js";

// measured, 811 waiver notes over four trackers, #8028
const HANDOFF_BEFORE =
	/(?:\bto|\btracked\s+in|\b(?:waits?|held|rides|(?:re-)?lands)\s+on)\s+(?:(?:the\s+)?(?:follow-up|issue|ticket)\s+)?$/i;
const ROUND_AFTER = /^\s?Q[0-9]/;

interface Handoff {
	n: number;
	criterion: string;
}
export interface Followup {
	state: string;
	body: string;
}

const handsOffTo = (note: string, c: Citation) =>
	HANDOFF_BEFORE.test(note.slice(0, c.index - (c.qualifier?.length ?? 0)));

interface Read {
	handoffs: Handoff[];
	unchecked: string[];
	cited: string[];
}

function readNote(note: string, criterion: string, self: number, into: Read) {
	for (const c of parseCitations(note)) {
		if (ROUND_AFTER.test(note.slice(c.end))) continue;
		if (c.qualifier === null && c.n === self) continue;
		const ref = `${c.qualifier ?? ""}${c.written}`;
		if (!handsOffTo(note, c))
			into.cited.push(
				`${ref} is cited in a waiver note but not read as where the check went`,
			);
		else if (c.qualifier === null) into.handoffs.push({ n: c.n, criterion });
		else
			into.unchecked.push(
				`waiver handed to ${ref} in another tracker — not read`,
			);
	}
}

function waiverHandoffs(body: string | null | undefined, self: number): Read {
	const into: Read = { handoffs: [], unchecked: [], cited: [] };
	const section = criteriaSection(body);
	const waived =
		section === null
			? []
			: taskItems(section).filter((i) => !i.ticked && i.waived);
	for (const { text, note } of waived)
		readNote(note, text.slice(0, text.length - note.length).trim(), self, into);
	return into;
}

const namesWaiverFrom = (text: string, self: number) =>
	waivedCheckLines(text).some((line) =>
		parseCitations(line).some((c) => c.qualifier === null && c.n === self),
	);

function readEach(
	ns: number[],
	read: (n: number) => Followup,
	unchecked: string[],
) {
	const seen = new Map<number, Followup | null>();
	for (const n of ns) {
		if (seen.has(n)) continue;
		try {
			seen.set(n, read(n));
		} catch (e) {
			seen.set(n, null);
			unchecked.push(
				`could not read #${n} (${caught(e).message.split("\n")[0]})`,
			);
		}
	}
	return seen;
}

export function waivedCheckRefusal(
	self: number,
	body: string | null | undefined,
	read: (n: number) => Followup,
): { refusal: string; unchecked: string[]; cited: string[] } {
	const { handoffs, unchecked, cited } = waiverHandoffs(body, self);
	const seen = readEach(
		handoffs.map((h) => h.n),
		read,
		unchecked,
	);
	const rows = handoffs
		.filter(({ n }) => {
			const followup = seen.get(n);
			return (
				followup?.state.toLowerCase() === "open" &&
				!namesWaiverFrom(followup.body, self)
			);
		})
		.map(({ n, criterion }) => `  - #${n} ← ${criterion}`);
	if (rows.length === 0) return { refusal: "", unchecked, cited };
	return {
		refusal: `#${self} waives acceptance criteria to open follow-ups that carry no \`**Waived check:**\` line naming #${self}:\n${rows.join("\n")}\nOn each follow-up, add the line, then close again: node ${scriptPath("issue-body.js")} append <follow-up> --text "**Waived check:** <the check> — from #${self}". A data gate there then needs its \`— runs by: YYYY-MM-DD\` date (rule:roadmap-gating). Where that issue is only a reason the note cites, not where the check went, cite it as one ("per #<n>", "blocked by #<n>").`,
		unchecked,
		cited,
	};
}
