// @vitest-environment node
import { expect, it, vi } from "vitest";
import { installRulingsTrailerHook } from "./commit-msg-testkit.ts";
import { readCommitReader } from "./commit-reader.mts";
import {
	buildCall,
	buildTrailerKit,
	COMMIT_COMMAND,
	SID,
} from "./rulings-trailer-testkit.ts";

const { dir, fakeShellRunning, writeTranscript } = buildTrailerKit(
	installRulingsTrailerHook,
);

it("waits 3 s for a call matching the commit's shell, then names none (#8553)", () => {
	fakeShellRunning(COMMIT_COMMAND);
	writeTranscript(null, [buildCall("main-1", "git commit -m other")]);
	writeTranscript("b7", [buildCall("sub-1", "git log")]);
	const sleep = vi.fn();
	expect(readCommitReader(SID, { sleep })).toEqual({
		unknown:
			"no running call of this session or its subagents matches this commit's shell",
	});
	expect(sleep.mock.calls.flat().reduce((a, b) => a + b, 0)).toBe(3000);
});

it("names the agent whose call is written while it waits", () => {
	fakeShellRunning(COMMIT_COMMAND);
	writeTranscript(null, [buildCall("main-1", "git commit -m other")]);
	writeTranscript("b7", []);
	const sleep = vi.fn(() => writeTranscript("b7", [buildCall("sub-1")]));
	expect(readCommitReader(SID, { sleep })).toEqual({
		agent: "b7",
		launchedIn: dir(),
	});
	expect(sleep).toHaveBeenCalledOnce();
});
