import { parseOrCode } from "./cli-args.js";
import { commandIssues } from "./dispatch-ledger.js";
import { gh, parseErrLine } from "./gh.js";
import { asObject } from "./json-shape.mts";
import { writeFd } from "./write-fd.js";

const DESIGN_PLUGIN = "impeccable@impeccable";
export const DESIGN_PASS_LABEL = "design-pass";

export function withDesignPlugin(settings?: string): string {
	const base =
		settings === undefined ? {} : (asObject(JSON.parse(settings)) ?? {});
	const plugins = asObject(base.enabledPlugins) ?? {};
	return JSON.stringify({
		...base,
		enabledPlugins: { ...plugins, [DESIGN_PLUGIN]: true },
	});
}

function readLabels(n: number, cwd?: string): string[] {
	const view = asObject(
		JSON.parse(
			gh(
				["issue", "view", String(n), "--json", "labels"],
				cwd === undefined ? {} : { cwd },
			),
		),
	);
	const labels = Array.isArray(view?.labels) ? view.labels : [];
	return labels
		.map((l) => asObject(l)?.name)
		.filter((x): x is string => typeof x === "string");
}

export interface DesignPass {
	design: boolean;
	unread: { n: number; why: string }[];
}

export function readIssuesDesignPass(
	issues: number[],
	cwd?: string,
): DesignPass {
	const unread: { n: number; why: string }[] = [];
	for (const n of issues) {
		try {
			if (readLabels(n, cwd).includes(DESIGN_PASS_LABEL))
				return { design: true, unread };
		} catch (e) {
			unread.push({ n, why: parseErrLine(e) || String(e) });
		}
	}
	return { design: false, unread };
}

export const buildUnreadNote = ({ n, why }: { n: number; why: string }) =>
	`#${n}'s labels could not be read (${why}), so a ${DESIGN_PASS_LABEL} label on it would not start impeccable.`;

const USAGE =
	"usage: node design-pass.mts plugin | settings <prompt>\n" +
	"  settings prints the --settings value that starts a design-pass ticket's session with impeccable on, or nothing\n";

function main(argv: string[]): number {
	const parsed = parseOrCode(argv, {
		usage: USAGE,
		commands: {
			plugin: { usage: USAGE, max: 0 },
			settings: { usage: USAGE, min: 1, max: 1 },
		},
	});
	if (typeof parsed === "number") return parsed;
	if (parsed.command === "plugin") {
		writeFd(1, `${DESIGN_PLUGIN}\n`);
		return 0;
	}
	const { design, unread } = readIssuesDesignPass(
		commandIssues(parsed.positionals[0] ?? ""),
	);
	for (const u of unread) writeFd(2, `note: ${buildUnreadNote(u)}\n`);
	if (design) writeFd(1, `${withDesignPlugin()}\n`);
	return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
