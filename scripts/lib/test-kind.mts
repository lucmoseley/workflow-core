// Vitest's default include collects both kinds: https://vitest.dev/config/#include
const JS_TEST_KINDS = ["test", "spec"];
const JS_EXT_PARTS = [["", "c", "m"], ["j", "t"], ["s"], ["", "x"]];
const buildCharClass = (chars: string[]): string => {
	const set = chars.filter(Boolean);
	const one = set.length === 1 ? set.join("") : `[${set.join("")}]`;
	return chars.includes("") ? `${one}?` : one;
};
export const JS_EXT_SOURCE = String.raw`\.${JS_EXT_PARTS.map(buildCharClass).join("")}`;
const JS_TEST_SOURCE = String.raw`\.(?:${JS_TEST_KINDS.join("|")})${JS_EXT_SOURCE}$`;
export const JS_TEST_FILE = new RegExp(JS_TEST_SOURCE);
const JS_EXTENSIONS = JS_EXT_PARTS.reduce<string[]>(
	(heads, part) => heads.flatMap((head) => part.map((c) => head + c)),
	[""],
);
const JS_TEST_SUFFIXES = JS_TEST_KINDS.flatMap((kind) =>
	JS_EXTENSIONS.map((ext) => `.${kind}.${ext}`),
);
const PY_TEST = String.raw`(?:^|\/)(?:test_[^/]*|[^/]*_test)\.py$`;
export const PY_TEST_FILE = new RegExp(PY_TEST);
// pytest's default `python_files`: https://docs.pytest.org/en/stable/reference/reference.html#confval-python_files
export const PYTEST_DEFAULT_FILES = ["test_*.py", "*_test.py"];
const CONFTEST = /(?:^|\/)conftest\.py$/;
const SUPPORT_NAME = "(?:testkit|harness|fixture|stub|fake)";

const PY_COLLECTED_SOURCE = String.raw`${PY_TEST}|(?:^|\/)[^/]+\.test\.py$`;
export const PY_COLLECTED_TEST = new RegExp(PY_COLLECTED_SOURCE);
export const COLLECTED_TEST = new RegExp(
	`(?:${JS_TEST_SOURCE}|${PY_COLLECTED_SOURCE})`,
);

const TEST_KIND = new RegExp(
	String.raw`(?:${JS_TEST_SOURCE}|(?:^|\/)(?:tests?|fixtures|testkits?|stubs|fakes)\/|[-_.]${SUPPORT_NAME}${JS_EXT_SOURCE}$|(?:^|\/)${SUPPORT_NAME}(?:[-_.][^/]*)?${JS_EXT_SOURCE}$|${PY_TEST}|${CONFTEST.source})`,
);

export const JS_EXT_SUFFIXES = JS_EXTENSIONS.map((ext) => `.${ext}`);
const JS_EXT_SET = new Set(JS_EXT_SUFFIXES);
export const isJsExt = (ext: string): boolean => JS_EXT_SET.has(ext);

export const isJsTestFile = (rel: string): boolean => JS_TEST_FILE.test(rel);

export const buildInfixTestName = (
	rel: string,
	infix: string,
): string | null =>
	isJsTestFile(rel)
		? rel.replace(JS_TEST_FILE, (suffix) => `.${infix}${suffix}`)
		: null;

export const pytestSiblings = (stem: string): string[] =>
	PYTEST_DEFAULT_FILES.map((glob) => glob.replace("*", stem));

const splitStem = (stem: string): { dir: string; base: string } => {
	const slash = stem.lastIndexOf("/") + 1;
	return { dir: stem.slice(0, slash), base: stem.slice(slash) };
};

export function siblingTests(stem: string): string[] {
	const { dir, base } = splitStem(stem);
	return [
		...JS_TEST_SUFFIXES.map((s) => `${stem}${s}`),
		...pytestSiblings(base).map((n) => `${dir}${n}`),
		`${stem}.test.py`,
	];
}

export function spellSiblingTests(stem: string): string {
	const { dir, base } = splitStem(stem);
	const ext = JS_EXT_PARTS.map((part) =>
		part.length === 1 ? part.join("") : `{${part}}`,
	).join("");
	return `${stem}.{${JS_TEST_KINDS}}.${ext}, ${pytestSiblings(base)
		.map((n) => `${dir}${n}`)
		.join(", ")} or ${stem}.test.py`;
}

export const isTestKind = (rel: string): boolean => TEST_KIND.test(rel);

export const isCollectedTestOrConftest = (rel: string): boolean =>
	COLLECTED_TEST.test(rel) || CONFTEST.test(rel);

export const isTestKindOrCollectedTest = (rel: string): boolean =>
	isTestKind(rel) || COLLECTED_TEST.test(rel);
