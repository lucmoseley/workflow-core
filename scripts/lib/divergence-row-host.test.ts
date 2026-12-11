// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sessionsOff } from "./divergence-row-host.js";
import { GIT_TIMEOUT_MS } from "./git.js";
import { mkScratchDir } from "./git-fixture.ts";
import { writePsStub } from "./ps-stub.ts";

let scratch: string;

beforeEach(() => {
	scratch = mkScratchDir("divergence-host-");
});

afterEach(() => {
	fs.rmSync(scratch, { recursive: true, force: true });
});

describe("sessionsOff", () => {
	it("counts one session per Claude bg-pty-host off the ps it is given (#1305)", () => {
		const ps = writePsStub(scratch, [
			"10 1 /home/u/.local/share/claude/versions/2.1.234 bg-pty-host --job a /spare/a.pty.sock",
			"11 1 claude bg-pty-host --job b /spare/b.pty.sock",
			"12 1 C:\\Users\\u\\claude.exe bg-pty-host --job c",
			"13 11 claude bg-spare",
			"14 1 vim bg-pty-host",
		]);
		expect(sessionsOff(ps, GIT_TIMEOUT_MS)).toBe(3);
	});

	it("answers null where the ps fails", () => {
		const ps = writePsStub(scratch, [], { fails: true });
		expect(sessionsOff(ps, GIT_TIMEOUT_MS)).toBeNull();
		expect(
			sessionsOff(path.join(scratch, "absent"), GIT_TIMEOUT_MS),
		).toBeNull();
	});
});
