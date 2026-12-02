// @vitest-environment node

import { describe, expect, it } from "vitest";
import { recordedActs } from "./gh-call-acts.js";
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
