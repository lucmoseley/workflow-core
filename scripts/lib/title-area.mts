import path from "node:path";
import { hostRoot } from "./host-root.js";
import { treeOf } from "./tree-members.js";

const TRAILING = new Set([...`)"']:,;.!?`]);

const bare = (token: string) => {
	let word = token.replaceAll("`", "").replace(/^[("'[]+/, "");
	for (let was = ""; was !== word; ) {
		was = word;
		let end = word.length;
		while (end > 0 && TRAILING.has(word.charAt(end - 1))) end--;
		word = word.slice(0, end).replace(/[’']s$/, "");
	}
	return word;
};

export const normaliseCodeWord = (word: string) =>
	(word.split("/").at(-1) ?? "")
		.replace(/([a-z0-9])([A-Z])/g, "$1-$2")
		.toLowerCase()
		.replace(/\.(m?js|cjs|mts|cts|ts|py|sh)$/, "")
		.replace(/\.test$/, "")
		.replace(/^guard-/, "");

const CODE_SHAPE = /^[A-Za-z][\w./-]*$/;
const isCamelCase = (word: string) => /^[a-z][a-z0-9]*[A-Z]/.test(word);
const NO_FILES: ReadonlySet<string> = new Set();
const namesOf = new Map<ReadonlySet<string>, Set<string>>();

export function readTrackedFiles(root = hostRoot()): ReadonlySet<string> {
	const { index, failure } = treeOf(root);
	if (failure !== null)
		throw new Error(`cannot read the files ${root} tracks: ${failure}`);
	return index ?? NO_FILES;
}

function readTrackedNames(): ReadonlySet<string> {
	const index = readTrackedFiles();
	let names = namesOf.get(index);
	if (!names) {
		names = new Set([...index].map((p) => normaliseCodeWord(path.basename(p))));
		namesOf.set(index, names);
	}
	return names;
}

const isCodeWord = (word: string, tracked: ReadonlySet<string>) =>
	CODE_SHAPE.test(word) &&
	(isCamelCase(word) ||
		(/[-._/]/.test(word) && tracked.has(normaliseCodeWord(word))));

const titleWords = (title: string) => title.split(/\s+/).map(bare);

export const titleFileNames = (title: string) =>
	titleWords(title)
		.filter((word) => /[-._/]/.test(word) || /[a-z][A-Z]/.test(word))
		.map(normaliseCodeWord);

export function areaOf(title: string): string | null {
	const tracked = readTrackedNames();
	const word = titleWords(title).find((w) => isCodeWord(w, tracked));
	return word === undefined ? null : normaliseCodeWord(word);
}
