import { lastEntry } from "./list-entry.mts";
import { unwrapArgv } from "./shell-parse.js";
import type { Token } from "./shell-tokens.js";
import { tokenise } from "./shell-tokens.js";
import { isAssignment, PARALLEL_NAMES, SHELLS } from "./shell-words.js";

const IN_TURN = new Set([";", "&&", "||", "\n"]);
const PIPES = new Set(["|", "|&"]);
// workflow-core#8715
const STARTS_NO_TEST = new Set(
	"[ cat cp cut diff echo exit export false grep head ls mkdir mv printf pwd rm sed set sleep sort tail tee test true uniq unset wc".split(
		" ",
	),
);
// workflow-core#8715
const RUNS_WHAT_IT_IS_HANDED = new Set([
	...SHELLS,
	...PARALLEL_NAMES,
	"eval",
	"find",
	"xargs",
]);

interface TestRead {
	isTest: (words: string[]) => boolean;
	isNamed: (words: string[]) => boolean;
	isRoot: (dir: string) => boolean;
}

function appendToken(lines: string[][][], token: Token): boolean {
	const line = lastEntry(lines, "pipeline");
	const command = lastEntry(line, "command");
	if (token.type === "word") {
		command.push(token.value);
		return token.subs.length === 0;
	}
	if (token.type === "redirect")
		return !token.op.startsWith("<<") && !token.target?.subs.length;
	if (IN_TURN.has(token.value)) lines.push([[]]);
	else if (PIPES.has(token.value)) line.push([]);
	else return false;
	return true;
}

function pipelinesOf(script: string): string[][][] | null {
	const lines: string[][][] = [[[]]];
	return tokenise(script).every((token) => appendToken(lines, token))
		? lines
		: null;
}

const basename = (word: string) => word.slice(word.lastIndexOf("/") + 1);

function testsOfCommand(written: string[], read: TestRead): string[][] | null {
	const at = written.findIndex((word) => !isAssignment(word));
	if (at < 0) return [];
	const command = written.slice(at);
	if (command.some((word) => RUNS_WHAT_IT_IS_HANDED.has(basename(word))))
		return null;
	const [head, dir, ...rest] = command;
	if (head === "cd")
		return dir !== undefined && rest.length === 0 && read.isRoot(dir)
			? []
			: null;
	const run = unwrapArgv(command).map(({ words }) => words);
	const tests = run.filter((words) => words.length > 0 && read.isTest(words));
	const isRead =
		run.length > 0 &&
		tests.every((words) => read.isNamed(words)) &&
		run.every(
			(words) =>
				tests.includes(words) || STARTS_NO_TEST.has(words[0] as string),
		);
	return isRead ? tests : null;
}

function testsOfPipeline(
	pipeline: string[][],
	read: TestRead,
): string[][] | null {
	const found = pipeline.map((command) => testsOfCommand(command, read));
	const tests = found.flatMap((each) => each ?? []);
	return found.includes(null) || tests.length > 1 ? null : tests;
}

export function testsInTurn(script: string, read: TestRead): string[][] | null {
	const pipelines = pipelinesOf(script)?.map((p) =>
		testsOfPipeline(p, read),
	) ?? [null];
	if (pipelines.includes(null)) return null;
	const tests = pipelines.flatMap((found) => found ?? []);
	return tests.length > 0 ? tests : null;
}
