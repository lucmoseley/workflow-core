import { withoutFences } from "./markdown-fence.mts";
import { requiredGroup } from "./regex-group.mts";

export const LINE_LABEL = (name: string) =>
	new RegExp(`^\\s*(?:[-*]\\s+)?\\**${name}:\\**\\s*(.*)$`);
const KEYS_LABEL = LINE_LABEL("Keys");
export const PATHS_LABEL = LINE_LABEL("Paths");

export const listOf = (value: string) =>
	value
		.split(",")
		.map((s) => s.trim().replace(/^`|`$/g, ""))
		.filter(Boolean);

export const labelled = (text: string, label: RegExp): string[] =>
	withoutFences(text)
		.split("\n")
		.flatMap((l) => {
			const m = label.exec(l);
			return m ? [requiredGroup(m, 1, label).trim()] : [];
		});

export const parseKeysLine = (text: string): string[] =>
	labelled(text, KEYS_LABEL).flatMap(listOf);

export const buildKeysLine = (keys: Iterable<string>) =>
	`Keys: ${[...keys].join(", ")}`;

export const buildPathsLine = (paths: Iterable<string>) =>
	`Paths: ${[...paths].join(", ")}`;

export const dropKeysLines = (body: string) =>
	body
		.split("\n")
		.filter((l) => !KEYS_LABEL.test(l))
		.join("\n");

const DECLARATIONS = [KEYS_LABEL, PATHS_LABEL, LINE_LABEL("Rulings")];

export const dropDeclarationLines = (body: string) =>
	body
		.split("\n")
		.filter((l) => !DECLARATIONS.some((label) => label.test(l)))
		.join("\n");
