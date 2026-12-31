import { unwrapArgv } from "./shell-parse.js";
import type { Token } from "./shell-tokens.js";
import { tokenise } from "./shell-tokens.js";
import { isAssignment } from "./shell-words.js";

const IN_TURN = new Set([";", "&&", "||", "\n"]);
const PIPES = new Set(["|", "|&"]);
// commands that start no test run of their own; any other, a mutation script among them, leaves the line unread (#8715)
const STARTS_NO_TEST = new Set(
	"[ cat cd cp cut diff echo exit export false grep head ls mkdir mv printf pwd rm sed set sleep sort tail tee test true uniq unset wc".split(
		" ",
	),
);

export interface TestRead {
	isTest: (words: string[]) => boolean;
	isNamed: (words: string[]) => boolean;
}

// adds a token to the pipelines read so far; false for one that runs things at once or is not read here
function isAdded(lines: string[][][], token: Token): boolean {
	const line = lines.at(-1) ?? [];
	if (token.type === "word") {
		line.at(-1)?.push(token.value);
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
	return tokenise(script).every((token) => isAdded(lines, token))
		? lines
		: null;
}

// a written command's words with its leading assignments dropped, as the shell takes them
const withoutAssignments = (words: string[]) => {
	const at = words.findIndex((word) => !isAssignment(word));
	return at < 0 ? [] : words.slice(at);
};

// one pipeline's test commands, or null where two of its stages run tests or a command cannot be read
function testsOf(
	pipeline: string[][],
	{ isTest, isNamed }: TestRead,
): string[][] | null {
	const run = pipeline
		.flatMap((command) => unwrapArgv(withoutAssignments(command)))
		.map(({ words }) => words)
		.filter((words) => words.length > 0);
	const tests = run.filter((words) => isTest(words));
	const isRead =
		tests.length <= 1 &&
		tests.every((words) => isNamed(words)) &&
		run.every((words) => isTest(words) || STARTS_NO_TEST.has(words[0] ?? ""));
	return isRead ? tests : null;
}

/** The test commands of a shell line that runs them one after another, or null. */
export function testsInTurn(script: string, read: TestRead): string[][] | null {
	const pipelines = pipelinesOf(script)?.map((p) => testsOf(p, read)) ?? [null];
	if (pipelines.includes(null)) return null;
	const tests = pipelines.flatMap((found) => found ?? []);
	return tests.length > 0 ? tests : null;
}
