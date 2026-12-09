import { buildCitableLineTest } from "./qualify-citations.js";
import { requiredGroup } from "./regex-group.mts";

const NAME = "[\\w:-]";
const HINT = new RegExp(`npm run (${NAME}*)`, "g");
const LINE_END_RUN = /npm run[ \t\r]*$/;
const LEADING_NAME = new RegExp(`^\\s*(${NAME}+)`);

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
	"scripts/lib/vitest-wrapper.js": ["test"],
};

export function hintsIn(rel: string, text: string): string[] {
	const comment = buildCitableLineTest(rel);
	const lines = text.split("\n");
	const withWrappedName = (line: string, i: number) => {
		const next = lines[i + 1]?.match(LEADING_NAME)?.[1];
		return next ? line.replace(LINE_END_RUN, `npm run ${next}`) : line;
	};
	return lines.flatMap((line, i) =>
		comment?.(line)
			? []
			: [...withWrappedName(line, i).matchAll(HINT)]
					.map((m) => requiredGroup(m, 1, HINT))
					.filter((name) => !ADOPTER_DECLARES.has(name))
					.filter((name) => !EXEMPT[rel]?.includes(name))
					.map((name) => `${rel}:${i + 1}: npm run ${name}`),
	);
}
