import type { LaunchKind } from "./suite-launch.js";

export const NPM = "npm";
const NODE_NAMES = ["node", "nodejs"];
const PYTHON = "python";
const PYTHON_NAME = new RegExp(`^${PYTHON}(?:[0-9]|$)`);
const PYTEST_NAMES = ["pytest", "py.test"];
export const COVERAGE = "coverage";
export const VITEST = "vitest";
export const VITEST_WRAPPER = "run-vitest.js";
export const PYTEST_WRAPPER = "run-pytest.js";
export const QUEUE_RUNNER = "queue-run.js";

export const isNodeName = (name: string): boolean => NODE_NAMES.includes(name);

export const isPythonName = (name: string): boolean => PYTHON_NAME.test(name);

export const isPytestName = (name: string): boolean =>
	PYTEST_NAMES.includes(name);

export type LaunchForm = LaunchKind | "queued" | "vitest";

const withArgs = (name: string) => `*${name} *`;

const anywhere = (name: string) => `*${name}*`;

const scriptOfNode = (script: string) => `*node*${script}*`;

const PACKAGE_SCRIPT_TEXTS = [
	withArgs(NPM),
	...NODE_NAMES.map((name) => `*${name}*--run*`),
];

const FORM_TEXTS: Record<LaunchForm, string[]> = {
	"npm-vitest": PACKAGE_SCRIPT_TEXTS,
	"npm-watch": PACKAGE_SCRIPT_TEXTS,
	"npm-py": [...PACKAGE_SCRIPT_TEXTS, scriptOfNode(PYTEST_WRAPPER)],
	wrapper: [scriptOfNode(VITEST_WRAPPER)], // ruling:R8533-1
	queued: [scriptOfNode(QUEUE_RUNNER)],
	other: [
		...NODE_NAMES.map(withArgs),
		anywhere(PYTHON),
		...PYTEST_NAMES.map(anywhere),
		withArgs(COVERAGE),
	],
	vitest: [withArgs(VITEST), `*${VITEST}`, anywhere(`${VITEST}@`)],
};

export const isLaunchForm = (value: unknown): value is LaunchForm =>
	typeof value === "string" && Object.hasOwn(FORM_TEXTS, value);

export function launchClauses(
	forms: LaunchForm[],
	runners: () => string[],
): string[] {
	const declared = forms.includes("other")
		? runners().filter((r) => r !== "")
		: [];
	const texts = [
		...forms.flatMap((form) => FORM_TEXTS[form]),
		...declared.map(anywhere),
	];
	return [...new Set(texts)].map((text) => `Bash(${text})`);
}

const NPX_VALUE_FLAGS = new Set(["-p", "--package", "-c", "--call"]);

export function npxTargetAt(words: readonly string[]) {
	const head = words[0];
	if (head !== "npx" && !head?.endsWith("/npx")) return -1;
	for (let i = 1; i < words.length; ) {
		const w = words[i];
		if (w === undefined || !w.startsWith("-")) return i;
		i += NPX_VALUE_FLAGS.has(w) ? 2 : 1;
	}
	return -1;
}
