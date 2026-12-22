import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { pricedGuard } from "./priced-options-guard-testkit.ts";

export let dir: string;
export let sid: string;

export const {
	transcriptWith,
	runGuardCli,
	runGuard,
	run,
	runWithMessage,
	runInJobWithMessage,
	runInJob,
} = pricedGuard(() => ({ dir, sid }));

export function pricedOptionsSandbox() {
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "priced-options-"));
		sid = `test-session-${Math.random().toString(36).slice(2)}`;
	});

	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});
}
