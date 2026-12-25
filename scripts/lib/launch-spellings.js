const NPM = "npm";
const NODE_NAMES = ["node", "nodejs"];
const PYTHON = "python";
const PYTHON_NAME = new RegExp(`^${PYTHON}(?:[0-9]|$)`);
const PYTEST_NAMES = ["pytest", "py.test"];
const COVERAGE = "coverage";
const VITEST = "vitest";
const VITEST_WRAPPER = "run-vitest.js";
const PYTEST_WRAPPER = "run-pytest.js";
const QUEUE_RUNNER = "queue-run.js";

/** @param {string} name */
const isNodeName = (name) => NODE_NAMES.includes(name);

/** @param {string} name */
const isPythonName = (name) => PYTHON_NAME.test(name);

/** @param {string} name */
const isPytestName = (name) => PYTEST_NAMES.includes(name);

/**
 * @typedef {import("./suite-launch.js").LaunchKind | "queued" | "vitest"} LaunchForm
 */

/** @param {string} name */
const withArgs = (name) => `*${name} *`;

/** @param {string} name */
const anywhere = (name) => `*${name}*`;

const PACKAGE_SCRIPT_TEXTS = [
	withArgs(NPM),
	...NODE_NAMES.map((name) => `*${name}*--run*`),
];

/** @type {Record<LaunchForm, string[]>} */
const FORM_TEXTS = {
	// ruling:R8533-1
	"npm-vitest": PACKAGE_SCRIPT_TEXTS,
	"npm-watch": PACKAGE_SCRIPT_TEXTS,
	"npm-py": [...PACKAGE_SCRIPT_TEXTS, anywhere(PYTEST_WRAPPER)],
	wrapper: [anywhere(VITEST_WRAPPER)],
	queued: [anywhere(QUEUE_RUNNER)],
	other: [
		...NODE_NAMES.map(withArgs),
		anywhere(PYTHON),
		...PYTEST_NAMES.map(anywhere),
		withArgs(COVERAGE),
	],
	vitest: [withArgs(VITEST), `*${VITEST}`],
};

/**
 * @param {LaunchForm[]} forms
 * @param {() => string[]} runners
 * @returns {string[]}
 */
function launchClauses(forms, runners) {
	const declared = forms.includes("other")
		? runners().filter((r) => r !== "")
		: [];
	const texts = [
		...forms.flatMap((form) => FORM_TEXTS[form]),
		...declared.map(anywhere),
	];
	return [...new Set(texts)].map((text) => `Bash(${text})`);
}

module.exports = {
	COVERAGE,
	NPM,
	PYTEST_WRAPPER,
	QUEUE_RUNNER,
	VITEST,
	VITEST_WRAPPER,
	isNodeName,
	isPytestName,
	isPythonName,
	launchClauses,
};
