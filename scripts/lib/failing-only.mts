import fs from "node:fs";
import path from "node:path";
import { toRepoPath } from "./already-red.js";
import {
	ALL_SELECTED_FLAG,
	fullFlagWord,
	stripWrapperFlags,
} from "./launch-route.js";
import { escapeRe } from "./regex-group.mts";
import { JS_TEST_FILE } from "./test-kind.mts";
import type { Marker } from "./test-pass-marker.js";
import {
	DEFAULT_SUITE,
	readFailures,
	readMarkers,
	suiteOf,
	UNNAMED_TEST,
} from "./test-pass-marker.js";

export interface Narrowed {
	argv: string[];
	note: string;
}

function selectionWords(argv: string[]): string[] | null {
	if (fullFlagWord(argv) !== null) return null;
	const words = stripWrapperFlags(argv);
	return words.every((w) => !w.startsWith("-") && JS_TEST_FILE.test(w))
		? [...words].sort()
		: null;
}

const sameWords = (a: string[], b: string[]) =>
	a.length === b.length && a.every((w, i) => w === b[i]);

const atOf = (m: Marker) => String(m.at ?? "");

function readLastRed(session: string, root: string): Marker | null {
	const mine = (m: Marker) =>
		m.sessionId === session &&
		suiteOf(m) === DEFAULT_SUITE &&
		!m.lander &&
		!m.refused;
	const newest = (markers: Marker[]) =>
		markers
			.filter(mine)
			.reduce<Marker | null>(
				(top, m) => (top && atOf(top) >= atOf(m) ? top : m),
				null,
			);
	const red = newest(readFailures({ root }));
	if (!red) return null;
	const certificate = newest(readMarkers({ root }));
	return certificate && atOf(certificate) > atOf(red) ? null : red;
}

function narrow(
	typed: string[],
	red: Marker,
	treeRoot: string,
): Narrowed | null {
	const scope = red.scope;
	const failures = scope?.failures ?? [];
	if (failures.length === 0 || (scope?.errors ?? 0) > 0) return null;
	const typedWords = selectionWords(typed);
	const redWords = selectionWords(red.narrowedFrom ?? red.argv ?? []);
	if (!typedWords || !redWords || !sameWords(typedWords, redWords)) return null;

	const files = [...new Set(failures.map((f) => toRepoPath(f.file, treeRoot)))];
	const names = [...new Set(failures.flatMap((f) => f.tests))];
	if (
		names.length === 0 ||
		names.includes(UNNAMED_TEST) ||
		files.some(
			(f) => path.isAbsolute(f) || !fs.existsSync(path.join(treeRoot, f)),
		)
	)
		return null;

	// vitest matches -t against the space-joined suite and test names: https://vitest.dev/guide/filtering
	const pattern = `(?:${names.map(escapeRe).join("|")})$`;
	const flags = typed.filter((w) => !typedWords.includes(w));
	return {
		argv: [...flags, ...files, "-t", pattern],
		note:
			`FAILING ONLY (workflow-core#7974) — your last run, at ${red.at}, was red and this repeats it, ` +
			`so only its ${names.length} failing test(s) run: ${files.join(", ")}. ` +
			`Once they pass, the same command runs the whole selection again; ${ALL_SELECTED_FLAG} runs it now.\n`,
	};
}

export function readFailingOnly(
	typed: string[],
	context: {
		session: string | null;
		lander: boolean;
		root: string | null;
		treeRoot: string;
	},
): Narrowed | null {
	const { session, lander, root, treeRoot } = context;
	if (!session || lander || !root || typed.includes(ALL_SELECTED_FLAG))
		return null;
	if (!selectionWords(typed)) return null;
	const red = readLastRed(session, root);
	return red ? narrow(typed, red, treeRoot) : null;
}
