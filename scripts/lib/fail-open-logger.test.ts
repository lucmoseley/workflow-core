// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { failOpenLogger, prefixedFailOpenLogger } from "./fail-open-logger.js";
import { readGuardErrorsLog } from "./guard-errors-log-testkit.ts";

let config: string;

beforeEach(() => {
	config = fs.mkdtempSync(path.join(os.tmpdir(), "fail-open-logger-"));
	vi.stubEnv("CLAUDE_CONFIG_DIR", config);
});

afterEach(() => {
	fs.rmSync(config, { recursive: true, force: true });
});

const fields = () => readGuardErrorsLog(config).trimEnd().split("\t").slice(1);

describe("failOpenLogger", () => {
	it("writes the where, the message and the detail as one line", () => {
		failOpenLogger("guard-x")?.("store unreadable", "skipped");
		expect(fields()).toEqual(["guard-x", "store unreadable", "skipped"]);
	});
});

describe("prefixedFailOpenLogger (#6228)", () => {
	it("prefixes the script name to what failed, beside the error's first line", () => {
		prefixedFailOpenLogger("inject-x")("transcript", new Error("not found"));
		expect(fields()).toEqual(["inject-x transcript", "Error: not found"]);
	});
});
