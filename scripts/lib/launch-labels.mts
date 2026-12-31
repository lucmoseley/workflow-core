import { parseOrCode } from "./cli-args.js";
import { commandIssues } from "./dispatch-ledger.js";
import { gh, parseErrLine } from "./gh.js";
import { asObject } from "./json-shape.mts";
import { writeFd } from "./write-fd.js";

const DESIGN_PLUGIN = "impeccable@impeccable";
export const DESIGN_PASS_LABEL = "design-pass";
export const COPY_DRAFT_LABEL = "copy-draft";

export function withDesignPlugin(settings?: string): string {
	const base =
		settings === undefined ? {} : (asObject(JSON.parse(settings)) ?? {});
	const plugins = asObject(base.enabledPlugins) ?? {};
	return JSON.stringify({
		...base,
		enabledPlugins: { ...plugins, [DESIGN_PLUGIN]: true },
	});
}

function readLabels(n: number, cwd: string): string[] {
	const view = asObject(
		JSON.parse(gh(["issue", "view", String(n), "--json", "labels"], { cwd })),
	);
	const labels = Array.isArray(view?.labels) ? view.labels : [];
	return labels
		.map((l) => asObject(l)?.name)
		.filter((x): x is string => typeof x === "string");
}

interface UnreadLabels {
	n: number;
	why: string;
}

export interface LaunchLabels {
	design: boolean;
	copyDraft: boolean;
	unread: UnreadLabels[];
}

export function readLaunchLabels(issues: number[], cwd: string): LaunchLabels {
	const found = new Set<string>();
	const unread: UnreadLabels[] = [];
	for (const n of issues) {
		try {
			for (const label of readLabels(n, cwd)) found.add(label);
		} catch (e) {
			unread.push({ n, why: parseErrLine(e) || String(e) });
		}
	}
	return {
		design: found.has(DESIGN_PASS_LABEL),
		copyDraft: found.has(COPY_DRAFT_LABEL),
		unread,
	};
}

export const buildUnreadNote = ({ n, why }: UnreadLabels) =>
	`#${n}'s labels could not be read (${why}), so a ${DESIGN_PASS_LABEL} label on it would not start impeccable.`;

const USAGE =
	"usage: node launch-labels.mts plugin | read <prompt>\n" +
	"  read prints, as JSON, what the labels on the issues the prompt's command takes change about its launch\n";

function main(argv: string[]): number {
	const parsed = parseOrCode(argv, {
		usage: USAGE,
		commands: {
			plugin: { usage: USAGE, max: 0 },
			read: { usage: USAGE, min: 1, max: 1 },
		},
	});
	if (typeof parsed === "number") return parsed;
	if (parsed.command === "plugin") {
		writeFd(1, `${DESIGN_PLUGIN}\n`);
		return 0;
	}
	const { unread, ...labels } = readLaunchLabels(
		commandIssues(parsed.positionals[0] ?? ""),
		process.cwd(),
	);
	const { design, copyDraft } = labels;
	for (const u of unread) {
		if (!design) writeFd(2, `note: ${buildUnreadNote(u)}\n`);
		if (!copyDraft)
			writeFd(
				2,
				`note: #${u.n}'s labels could not be read, so a ${COPY_DRAFT_LABEL} label on it would not start the session on Opus.\n`,
			);
	}
	writeFd(1, `${JSON.stringify(labels)}\n`);
	return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
