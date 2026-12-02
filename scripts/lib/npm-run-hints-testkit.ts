import { buildCitableLineTest } from "./qualify-citations.js";
import { requiredGroup } from "./regex-group.mts";

const HINT = /npm run ([\w:-]*)/g;
const LINE_END_RUN = /npm run[ \t]*$/;
const LEADING_NAME = /^\s*([\w:-]*)/;

const ADOPTER_DECLARES = new Set([
	"test:changed",
	"test:py",
	"check:sh",
	"check:ci",
]);

const EXEMPT: Record<string, string[]> = {
	"docs/agents/rules/vercel-build-on-push.txt": ["build"],
	"scripts/check-doc-map.js": ["gen:"],
	"scripts/check-tracker-sweep.js": ["check:"],
	"scripts/generate-rule-fragments.js": ["gen:rule-fragments"],
	"scripts/lib/infer-commands.js": [""],
	"scripts/lib/suite-queue.js": ["test"],
};

export function hintsIn(rel: string, text: string): string[] {
	const comment = buildCitableLineTest(rel);
	const lines = text.split("\n");
	const joined = (line: string, i: number) => {
		const next = lines[i + 1]?.match(LEADING_NAME)?.[1] ?? "";
		return line.replace(LINE_END_RUN, `npm run ${next}`);
	};
	return lines.flatMap((line, i) =>
		comment?.(line)
			? []
			: [...joined(line, i).matchAll(HINT)]
					.map((m) => requiredGroup(m, 1, HINT))
					.filter((name) => !ADOPTER_DECLARES.has(name))
					.filter((name) => !EXEMPT[rel]?.includes(name))
					.map((name) => `${rel}:${i + 1}: npm run ${name}`),
	);
}
