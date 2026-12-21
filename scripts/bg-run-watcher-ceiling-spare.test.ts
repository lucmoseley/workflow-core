// @vitest-environment node

import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	bgRunRoot,
	check,
	QUICK_BEAT,
	QUICK_THREE_BEATS_S,
	root,
	run,
} from "./lib/bg-run-testkit.ts";
import { pollLines, untilThreePasses } from "./lib/bg-run-watcher-testkit.ts";
import { DEADLINE_ENV } from "./lib/suite-ceiling.js";

bgRunRoot();

describe("the suite ceiling's backstop (#2704)", () => {
	it("never kills a run whose deadline the wall clock has passed but the monotonic clock has not (#2886)", () => {
		const got = run(
			[
				"run",
				"resumed",
				"sh",
				"-c",
				`echo "1001 $$" > "$${DEADLINE_ENV}"; ${untilThreePasses("^nap ")}; echo finished`,
			],
			{
				...QUICK_BEAT,
				WFC_BG_CEILING_GRACE_S: "0",
				WFC_BG_MONO: "1000",
				WFC_BG_NOW: String(Math.floor(Date.now() / 1000) + 86_400),
			},
		);

		expect(got.status).toBe(0);
		expect(check("resumed").stdout).toMatch(/^DONE exit=0$/m);
		expect(pollLines(/^nap /).length).toBeGreaterThanOrEqual(3);
		expect(existsSync(join(root, "kills.jsonl"))).toBe(false);
	});

	it("logs once, never per poll, when the monotonic clock will not read (#3160)", () => {
		const got = run(
			[
				"run",
				"clockless",
				"sh",
				"-c",
				`echo "1 $$" > "$${DEADLINE_ENV}"; ${untilThreePasses("^mono-unread$")}; echo finished`,
			],
			{
				...QUICK_BEAT,
				WFC_BG_CEILING_GRACE_S: "0",
				WFC_BG_MONO: "unreadable",
			},
		);

		expect(got.status).toBe(0);
		const out = check("clockless").stdout;
		expect(out).toMatch(/^DONE exit=0$/m);
		expect(
			out.match(
				/^bg-run: the monotonic clock would not read \(#2886\), so the suite ceiling's backstop skips each poll it fails on \(#3160\)$/gm,
			),
		).toHaveLength(1);
		expect(pollLines(/^mono-unread$/).length).toBeGreaterThanOrEqual(2);
		expect(existsSync(join(root, "kills.jsonl"))).toBe(false);
	});

	it("never kills a command that writes no deadline file", () => {
		const got = run(
			[
				"run",
				"plain",
				"sh",
				"-c",
				`sleep ${QUICK_THREE_BEATS_S}; echo finished`,
			],
			{
				...QUICK_BEAT,
				WFC_BG_CEILING_GRACE_S: "0",
			},
		);

		expect(got.status).toBe(0);
		expect(check("plain").stdout).toMatch(/^DONE exit=0$/m);
		expect(existsSync(join(root, "kills.jsonl"))).toBe(false);
	});
});
