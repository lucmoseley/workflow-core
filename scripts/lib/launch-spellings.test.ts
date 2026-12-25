// @vitest-environment node
import { describe, expect, it } from "vitest";
import spellings from "./fixtures/launch-spellings.json" with { type: "json" };
import { isAdmitted, readDispatchRows } from "./guard-cores.js";
import { parseCommand, TEXT_ONLY_PORTS, walkCommands } from "./shell-parse.js";
import { decodedWords } from "./shell-words.js";
import { launchForm } from "./suite-launch.js";

const PORTS = { runners: () => [], isWrapperScript: () => false };

const formsOf = (command: string) => {
	const forms: string[] = [];
	walkCommands(
		parseCommand(command, {}),
		(cmd) => {
			for (const run of cmd.runs()) {
				const form = launchForm(decodedWords(run.words, cmd.spans), PORTS);
				if (form !== null) forms.push(form);
			}
		},
		{ ...TEXT_ONLY_PORTS, descend: {} },
	);
	return [...new Set(forms)];
};

const READERS: Record<string, string[]> = {
	"npm-vitest": [
		"guard-test-timeout",
		"guard-suite-concurrency",
		"guard-unasked-rerun",
	],
	"npm-watch": ["guard-suite-concurrency"],
	"npm-py": ["guard-suite-concurrency"],
	wrapper: ["guard-test-timeout", "guard-suite-concurrency"],
	queued: ["guard-test-timeout", "guard-suite-concurrency"],
	other: ["guard-suite-concurrency"],
	vitest: ["guard-vitest-wrapper"],
};

const admittedAmong = (names: string[], command: string) =>
	readDispatchRows("PreToolUse")
		.filter(
			(row) =>
				names.includes(row.name) &&
				isAdmitted(row, { tool_name: "Bash", tool_input: { command } }),
		)
		.map((row) => row.name);

describe("the launch spellings (#8533)", () => {
	it.each(spellings)(
		"reads `$command` as $form, admitted to every guard of that form",
		({ command, form }) => {
			expect(formsOf(command)).toEqual(form === null ? [] : [form]);
			const readers = form === null ? [] : (READERS[form] ?? []);
			expect(admittedAmong(readers, command)).toEqual(readers);
		},
	);

	it("hold every form a guard reads", () => {
		expect(new Set(spellings.flatMap(({ form }) => form ?? []))).toEqual(
			new Set(Object.keys(READERS)),
		);
	});

	it("let an ordinary command through to none of those guards", () => {
		const guards = [...new Set(Object.values(READERS).flat())];
		for (const command of ["ls", "git status", "cat vitest.config.ts"])
			expect(admittedAmong(guards, command)).toEqual([]);
	});
});
