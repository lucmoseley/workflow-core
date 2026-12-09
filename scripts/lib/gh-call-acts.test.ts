// @vitest-environment node

import { describe, expect, it } from "vitest";
import { readComment } from "./gh-call-acts.js";
import { parseCommand } from "./shell-parse.js";

describe("readComment", () => {
	it.each([
		["--body-file=~/b.md", "the cwd"],
		["-F~/b.md", "the cwd"],
		["--body-file ~/b.md", "HOME"],
		["-F ~/b.md", "HOME"],
	])(
		"reads %s from %s, as bash leaves a tilde joined to --body-file= or -F unexpanded (#6611)",
		(word, from) => {
			const subject = `gh issue comment 1 ${word}`;
			const parsed = parseCommand(subject, [], {});
			const files: Record<string, string> = {
				"/w/~/b.md": "the cwd\n",
				"/h/b.md": "HOME\n",
			};
			const gh = {
				args: ["issue", "comment", "1", ...word.split(" ")],
				repo: null,
			};
			const call = readComment(gh, {
				spans: parsed.spans,
				subject,
				cwd: "/w",
				home: "/h",
				readFile: (file: string) => files[file],
			});
			expect(call?.body.text).toBe(from);
		},
	);
});
