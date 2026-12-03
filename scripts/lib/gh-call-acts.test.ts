// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	COMMENT_SPELLING,
	readIssueCall,
	recordedActs,
} from "./gh-call-acts.js";
import { fakeKitContext } from "./kit-context-fake.ts";
import { type Command, parseCommand, walkCommands } from "./shell-parse.js";

describe("recordedActs (#6035)", () => {
	it("records nothing for a command that is not gh, whatever its words", () => {
		const subject = "x api -X POST repos/o/r/issues/1/dependencies/blocked_by";
		const parsed = parseCommand(subject);
		const acts: string[] = [];
		const ctx = fakeKitContext({
			payload: {},
			envSession: "",
			home: "/",
			originUrl: () => "",
			readFile: () => undefined,
			recordAct: () => undefined,
		});
		walkCommands(
			parsed,
			(cmd: Command) => {
				acts.push(
					...recordedActs(cmd, {
						subject,
						spans: parsed.spans,
						output: "",
						ctx,
					}),
				);
			},
			{ cwd: "/", fallbackCwd: "/", vars: {}, isDir: () => true },
		);
		expect(acts).toEqual([]);
	});
});

describe("readIssueCall", () => {
	it.each([
		["--body-file=~/b.md", "the cwd"],
		["-F~/b.md", "the cwd"],
		["--body-file ~/b.md", "HOME"],
		["-F ~/b.md", "HOME"],
	])(
		"reads %s from %s, as bash leaves a tilde joined to --body-file= or -F unexpanded (#6611)",
		(word, from) => {
			const subject = `gh issue comment 1 ${word}`;
			const parsed = parseCommand(subject);
			const files: Record<string, string> = {
				"/w/~/b.md": "the cwd\n",
				"/h/b.md": "HOME\n",
			};
			const call = readIssueCall("comment", ["1", ...word.split(" ")], {
				spans: parsed.spans,
				subject,
				...COMMENT_SPELLING,
				cwd: "/w",
				home: "/h",
				readFile: (file: string) => files[file],
			});
			expect(call.body.text).toBe(from);
		},
	);
});
