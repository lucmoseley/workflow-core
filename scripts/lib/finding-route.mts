import { originLabel } from "./issue-origin.js";
import { buildLineRe } from "./marker-line.js";
import { requiredGroup } from "./regex-group.mts";
import { docPath } from "./script-path.js";
import { UUID_SOURCE } from "./session-uuid.js";
import { normaliseCodeWord, titleFileNames } from "./title-area.mts";

export const FINDING_ORIGINS = ["found-in-passing", "code-review"] as const;
export const SEVERE_CLASSES = ["reached", "fails-open", "red-main"] as const;
type SevereClass = (typeof SEVERE_CLASSES)[number];
export const PROMOTED_ORIGIN = "findings-log-script";

export const isFinding = (labels: string[]) =>
	FINDING_ORIGINS.some((o) => labels.includes(originLabel(o)));

export const isFindingOrigin = (origin: string | undefined) =>
	origin !== undefined &&
	(FINDING_ORIGINS as readonly string[]).includes(origin);

const REACHED_LINE = buildLineRe("Reached by", "(.*)$");
const REACH_FORM = new RegExp(
	`^[ \\t]*\`([^\`\\n]+)\`[ \\t]+in session[ \\t]+\`?(${UUID_SOURCE})\`?`,
	"i",
);
const PLACEHOLDER = /^(?:<[^>]*>|n\/?a|none|tbd|todo|\.{3}|…|command|cmd)$/i;
const REACH_SHAPE =
	"**Reached by:** `<the command, as typed>` in session <the session id that typed it>";

export interface SessionCalls {
	commands: string[];
	edited: string[];
}

type Reach =
	| { kind: "none" }
	| { kind: "malformed" }
	| { kind: "given"; command: string; session: string };

function parseReach(body: string | null | undefined): Reach {
	const line = REACHED_LINE.exec(String(body ?? ""));
	if (!line) return { kind: "none" };
	const form = REACH_FORM.exec(requiredGroup(line, 1, REACHED_LINE));
	if (!form) return { kind: "malformed" };
	const command = requiredGroup(form, 1, REACH_FORM);
	if (PLACEHOLDER.test(command.trim())) return { kind: "malformed" };
	return {
		kind: "given",
		command,
		session: requiredGroup(form, 2, REACH_FORM).toLowerCase(),
	};
}

const isReached = (body: string | null | undefined) =>
	parseReach(body).kind === "given";

export const isRankedBug = (issue: {
	labels: string[];
	body?: string | null;
}) =>
	issue.labels.includes("bug") &&
	((!isFinding(issue.labels) &&
		!issue.labels.includes(originLabel(PROMOTED_ORIGIN))) ||
		isReached(issue.body));

const firstReachLine = (body: string) =>
	REACHED_LINE.exec(body)?.[0].trim() ?? null;

export const isReachAdded = (before: string, after: string) => {
	const line = firstReachLine(after);
	return line !== null && line !== firstReachLine(before);
};

const reachFormText = () =>
	`Write it as ${REACH_SHAPE}, quoting a command a session not working on that code typed (workflow-core#7140), or drop the line. ${docPath("agents/issue-tracker.md")} §Findings log.`;

export function reachRefusal(
	{ title, body }: { title: string; body: string },
	readSession: (session: string) => SessionCalls | null,
): string | null {
	const reach = parseReach(body);
	if (reach.kind === "none") return null;
	if (reach.kind === "malformed")
		return `the body's **Reached by:** line is not in its form. ${reachFormText()}`;
	const calls = readSession(reach.session);
	if (calls === null)
		return `the **Reached by:** line names session ${reach.session}, and no transcript of it is on this machine. ${reachFormText()}`;
	if (!calls.commands.some((c) => c.includes(reach.command)))
		return `session ${reach.session} typed no Bash command holding \`${reach.command}\`, so the **Reached by:** line shows no reach. ${reachFormText()}`;
	const named = new Set(titleFileNames(title));
	const worked = calls.edited.find((f) => named.has(normaliseCodeWord(f)));
	if (worked !== undefined)
		return `session ${reach.session} edited ${worked}, so it was working on the code this finding names; a corner a session reaches while working on that code is no reach. ${reachFormText()}`;
	return null;
}

const EVIDENCE: Record<SevereClass, { marker: string; names: string }> = {
	reached: {
		marker: "Reached by",
		names: "the command an ordinary session typed and that session's id",
	},
	"fails-open": {
		marker: "Fails open",
		names: "the guard and the input it let through",
	},
	"red-main": {
		marker: "Red main",
		names: "the failing check and the `main` sha",
	},
};

const isSevereClass = (v: string): v is SevereClass =>
	(SEVERE_CLASSES as readonly string[]).includes(v);

export function severeRefusal(
	severe: string | undefined,
	body: string,
): string | null {
	if (severe === undefined) return null;
	if (!isSevereClass(severe))
		return `--severe '${severe}' is not a class: one of ${SEVERE_CLASSES.join(", ")}.`;
	const { marker, names } = EVIDENCE[severe];
	if (buildLineRe(marker, "\\S").test(body)) return null;
	return `--severe ${severe} needs its evidence: a body line \`**${marker}:**\` naming ${names}. Write it, or drop --severe and log the finding with --fingerprint-file, --fingerprint-check and --fingerprint-kind.`;
}
