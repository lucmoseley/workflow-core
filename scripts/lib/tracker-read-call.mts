import { apiPath, scanApi } from "./gh-api-call.js";
import type { ToolCall } from "./guard-fires.js";
import {
	type Command,
	type GhWords,
	ghWords,
	isPipeFed,
	parseCommand,
	TEXT_ONLY_PORTS,
	walkCommands,
} from "./shell-parse.js";
import { literal } from "./shell-words.js";

const ISSUES_PATH = /^repos\/[^/]+\/[^/]+\/issues(?:[/?]|$)/;

const TEXT_FILTERS = new Set([
	"awk",
	"cat",
	"column",
	"cut",
	"fold",
	"grep",
	"head",
	"jq",
	"less",
	"nl",
	"sed",
	"sort",
	"tail",
	"tr",
	"uniq",
	"wc",
]);

function isIssueCall({ args }: GhWords, spans: string[]): boolean {
	const [verb, sub] = args.map((w) => literal(w, spans).text);
	if (verb === "issue") return true;
	if (verb === "search") return sub === "issues";
	if (verb !== "api") return false;
	return ISSUES_PATH.test(apiPath(scanApi(args.slice(1), spans).endpoint));
}

type Step = "silent" | "tracker" | "other";

function stepOf(cmd: Command, pipeFed: boolean): Step {
	const head = cmd.words[0];
	if (head === undefined) return "silent";
	const name = literal(head, cmd.spans).text;
	if (name === "cd" || (pipeFed && TEXT_FILTERS.has(name))) return "silent";
	const calls = ghWords(cmd);
	return calls.length > 0 && calls.every((gh) => isIssueCall(gh, cmd.spans))
		? "tracker"
		: "other";
}

export function isTrackerOnlyCall(call: ToolCall): boolean {
	const command = call.input?.command;
	if (call.name !== "Bash" || typeof command !== "string") return false;
	const parsed = parseCommand(command, {});
	const steps = new Set<Step>();
	walkCommands(
		parsed,
		(cmd: Command) => steps.add(stepOf(cmd, isPipeFed(parsed, cmd.segIdx))),
		TEXT_ONLY_PORTS,
	);
	return steps.has("tracker") && !steps.has("other");
}
