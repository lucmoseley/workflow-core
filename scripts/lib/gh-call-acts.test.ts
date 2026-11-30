// @vitest-environment node

import { describe, expect, it } from "vitest";

const { parseCommand, walkCommands } = require("./shell-parse.js");
const { recordedActs } = require("./gh-call-acts.js") as {
	recordedActs: (cmd: unknown, at: object) => string[];
};

describe("recordedActs (#6035)", () => {
	it("records nothing for a command that is not gh, whatever its words", () => {
		const subject = "x api -X POST repos/o/r/issues/1/dependencies/blocked_by";
		const parsed = parseCommand(subject);
		const acts: string[] = [];
		walkCommands(
			parsed,
			(cmd: unknown) => {
				acts.push(
					...recordedActs(cmd, {
						subject,
						spans: parsed.spans,
						output: "",
						ctx: {},
					}),
				);
			},
			{ cwd: "/", fallbackCwd: "/", isDir: () => true, log: () => undefined },
		);
		expect(acts).toEqual([]);
	});
});
