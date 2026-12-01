import { buildCitableLineTest } from "./qualify-citations.js";
import { requiredGroup } from "./regex-group.mts";

const HINT = /npm run ([\w:-]*)/g;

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
	return text.split("\n").flatMap((line, i) =>
		comment?.(line)
			? []
			: [...line.matchAll(HINT)]
					.map((m) => requiredGroup(m, 1, HINT))
					.filter((name) => !ADOPTER_DECLARES.has(name))
					.filter((name) => !EXEMPT[rel]?.includes(name))
					.map((name) => `${rel}:${i + 1}: npm run ${name}`),
	);
}
