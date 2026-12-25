import { writeGoverns } from "./governs-list.mts";
import { fencedLines, withoutFences } from "./markdown-fence.mts";
import { requiredGroup } from "./regex-group.mts";

export const buildLineLabel = (name: string) =>
	new RegExp(`^\\s*(?:[-*]\\s+)?\\**${name}:\\**\\s*(.*)$`);
const KEYS_LABEL = buildLineLabel("Keys");
export const PATHS_LABEL = buildLineLabel("Paths");

export const parseList = (value: string) =>
	value
		.split(",")
		.map((s) => s.trim().replace(/^`|`$/g, ""))
		.filter(Boolean);

export const parseLabelled = (text: string, label: RegExp): string[] =>
	withoutFences(text)
		.split("\n")
		.flatMap((l) => {
			const m = label.exec(l);
			return m ? [requiredGroup(m, 1, label).trim()] : [];
		});

export const parseKeysLine = (text: string): string[] =>
	parseLabelled(text, KEYS_LABEL).flatMap(parseList);

export const buildKeysLine = (keys: Iterable<string>) =>
	`Keys: ${[...keys].join(", ")}`;

export const buildPathsLine = (paths: Iterable<string>) =>
	`Paths: ${writeGoverns(paths)}`;

function dropLabelledLines(body: string, labels: RegExp[]) {
	const lines = body.split("\n");
	const fenced = fencedLines(lines);
	return lines
		.filter((l, i) => fenced[i] || !labels.some((label) => label.test(l)))
		.join("\n");
}

export const dropKeysLines = (body: string) =>
	dropLabelledLines(body, [KEYS_LABEL]);

const DECLARATIONS = [KEYS_LABEL, PATHS_LABEL, buildLineLabel("Rulings")];

export const dropDeclarationLines = (body: string) =>
	dropLabelledLines(body, DECLARATIONS);
