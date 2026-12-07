// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readSessionCalls } from "./session-calls.mts";

const SESSION = "0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0";

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "session-calls-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const buildCall = (name: string, input: object) =>
	JSON.stringify({
		type: "assistant",
		message: { content: [{ type: "tool_use", name, input }] },
	});

describe("readSessionCalls (#7118)", () => {
	it("reads the Bash commands and edited files of a session and its subagents", () => {
		fs.writeFileSync(
			path.join(dir, `${SESSION}.jsonl`),
			[
				buildCall("Bash", { command: "git -C ../x status" }),
				buildCall("Edit", { file_path: "/r/scripts/lib/a.js" }),
				JSON.stringify({ type: "user", message: { content: "tool_use" } }),
				"not json, but naming tool_use",
			].join("\n"),
		);
		const sub = path.join(dir, SESSION, "subagents");
		fs.mkdirSync(sub, { recursive: true });
		fs.writeFileSync(
			path.join(sub, "agent-1.jsonl"),
			buildCall("Write", { file_path: "/r/b.mts" }),
		);
		expect(readSessionCalls(SESSION, [dir])).toEqual({
			commands: ["git -C ../x status"],
			edited: ["/r/scripts/lib/a.js", "/r/b.mts"],
		});
	});

	it("answers null for a session with no transcript", () => {
		expect(readSessionCalls(SESSION, [dir])).toBeNull();
	});
});
