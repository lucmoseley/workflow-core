import readline from "node:readline";
import { parseCommand, TEXT_ONLY_PORTS, walkCommands } from "./shell-parse.js";
import { decodedWords, gitRunWords, stepGitOptions } from "./shell-words.js";
import { launchForm, otherSuiteOf, packageScriptOf } from "./suite-launch.js";

const PORTS = { ...TEXT_ONLY_PORTS, descend: {} };

const LAUNCH_PORTS = { runners: () => [], isWrapperScript: () => false };

const FILE_REDIRECTS = new Set([
	"append",
	"truncate",
	"clobber",
	"read-write",
	"read",
]);

interface RunRecord {
	words: string[];
	git: string[];
	redirects: string[];
	launch: string | null;
	packageScript: string | null;
}

function launchOf(words: string[]) {
	const form = launchForm(words, LAUNCH_PORTS);
	return form === "other" ? otherSuiteOf(words, LAUNCH_PORTS.runners) : form;
}

function parseRuns(text: string): {
	commands: RunRecord[];
	heredocs: string[];
} {
	const commands: RunRecord[] = [];
	const heredocs: string[] = [];
	walkCommands(
		parseCommand(text, {}),
		(cmd) => {
			heredocs.push(...cmd.bodies());
			if (cmd.hasReadableScripts()) return;
			const redirects = cmd
				.redirects()
				.flatMap((r) => (FILE_REDIRECTS.has(r.kind) ? [r.target] : []));
			for (const run of cmd.runs()) {
				const words = decodedWords(run.words, cmd.spans);
				const git = gitRunWords(run.words, cmd.spans)
					? words.slice(stepGitOptions(run.words, cmd.spans))
					: [];
				commands.push({
					words,
					git,
					redirects,
					launch: launchOf(words),
					packageScript: packageScriptOf(words)?.script ?? null,
				});
			}
		},
		PORTS,
	);
	return { commands, heredocs };
}

function answer(line: string) {
	try {
		return parseRuns(JSON.parse(line));
	} catch (error) {
		return { commands: [], heredocs: [], error: String(error) };
	}
}

if (import.meta.main) {
	const lines = readline.createInterface({ input: process.stdin });
	lines.on("line", (line) => {
		process.stdout.write(`${JSON.stringify(answer(line))}\n`);
	});
}
