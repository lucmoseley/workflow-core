// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	ADMITTED_AUTH,
	buildAuthStatusBranch,
	REFUSED_AUTH,
	writeSeatHelper,
} from "./lib/auth-status-fake.ts";
import {
	buildRunEnv,
	dir,
	logA,
	SCRIPT,
} from "./lib/measure-spare-warm-testkit.ts";
import { runInProcessAsync } from "./lib/run-in-process.js";
import { shellQuote } from "./lib/sh-quote.mts";

describe("the probe's auth (#2236)", () => {
	const bgCalls = () => path.join(dir, "bg-calls");
	const probe = (env: Record<string, string> = {}) => {
		const stub = path.join(dir, "claude");
		fs.writeFileSync(
			stub,
			`#!/bin/bash\n${buildAuthStatusBranch()}\necho "$*" >> ${shellQuote(bgCalls())}\n`,
			{ mode: 0o755 },
		);
		fs.writeFileSync(logA(), "");
		return runInProcessAsync(SCRIPT, ["--probe", "--timeout-seconds", "1"], {
			env: { ...buildRunEnv(), WFC_CLAUDE_BIN: stub, ...env },
		});
	};

	it.each(REFUSED_AUTH)(
		"refuses under %s, before any probe launches",
		async (name, env) => {
			const r = await probe(env);
			expect(r.status).toBe(2);
			expect(r.stderr).toMatch(new RegExp(`^REFUSED: .*${name} is set`));
			expect(fs.existsSync(bgCalls())).toBe(false);
		},
	);

	it("refuses an apiKeyHelper in the seat's settings", async () => {
		writeSeatHelper(path.join(dir, "a"));
		const r = await probe();
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("apiKeyHelper");
		expect(fs.existsSync(bgCalls())).toBe(false);
	});

	it.each(ADMITTED_AUTH)("launches the probe on %s", async (_name, env) => {
		const r = await probe(env);
		expect(r.status).toBe(1);
		expect(fs.readFileSync(bgCalls(), "utf8")).toMatch(/^--bg /);
	});
});
