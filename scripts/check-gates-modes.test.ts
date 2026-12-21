// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	dir,
	gatedOn,
	ghLog,
	type Issue,
	run,
	stubGh,
	WATCH,
} from "./lib/check-gates-testkit.ts";
import { stubGhScript } from "./lib/gh-stub.ts";
import { shellQuote } from "./lib/sh-quote.mts";

describe("modes", () => {
	it("--json carries the whole reading, not the truncated row", () => {
		const long = Array.from({ length: 9 }, (_, i) => `line ${i}`).join("\\n");
		const r = run(
			["--json"],
			stubGh([
				{ number: 7, body: gatedOn(`printf ${shellQuote(`${long}\\n`)}`) },
			]),
		);
		const env = JSON.parse(r.out);
		expect(env).toMatchObject({
			conditioned: 1,
			repairs: 0,
			unstated: 0,
			timeoutSeconds: 60,
		});
		expect(env.rows[0].reading.split("\n")).toHaveLength(9);
	});

	it("--notify prints the repairs alone, never the whole table", () => {
		const r = run(
			["--notify"],
			stubGh([
				{ number: 7, body: gatedOn("echo 41") },
				{ number: 8, body: gatedOn("false") },
			]),
		);
		expect(r.status).toBe(0);
		expect(r.out).toContain("#8");
		expect(r.out).not.toContain("#7");
	});

	it("--notify says nothing at all when every segment runs", () => {
		const r = run(
			["--notify"],
			stubGh([{ number: 7, body: gatedOn("echo 41") }]),
		);
		expect(r.out.trim()).toBe("");
	});

	const stubOne = (answer: (Issue & { state: string }) | string) => {
		const fixture = path.join(dir, "issue.json");
		const isError = typeof answer === "string";
		fs.writeFileSync(
			fixture,
			isError
				? answer
				: JSON.stringify({
						title: "t",
						html_url: "http://example/",
						...answer,
					}),
		);
		return stubGhScript(
			dir,
			`#!/bin/sh\nprintf '%s\\n' "$*" >> ${shellQuote(ghLog)}\n${
				isError
					? `cat ${shellQuote(fixture)} >&2\nexit 1`
					: `cat ${shellQuote(fixture)}`
			}\n`,
		);
	};

	it("--issue reads that one issue directly, never the open list (#2565)", () => {
		const r = run(
			["--issue", "8"],
			stubOne({ number: 8, state: "open", body: gatedOn("echo eight") }),
		);
		expect(r.out).toContain("eight");
		expect(fs.readFileSync(ghLog, "utf8").trim()).toBe(
			"api repos/{owner}/{repo}/issues/8",
		);
	});

	it("--issue on a closed issue prints the not-gated line", () => {
		const r = run(
			["--issue", "8"],
			stubOne({ number: 8, state: "closed", body: gatedOn("echo eight") }),
		);
		expect(r.status).toBe(0);
		expect(r.out).toContain("#8 is not an open or `watch:closed` issue");
		expect(r.out).not.toContain("eight");
	});

	it("--issue on a closed watch:closed issue reads its gate", () => {
		const r = run(
			["--issue", "8"],
			stubOne({
				number: 8,
				state: "closed",
				labels: WATCH,
				body: gatedOn("echo eight"),
			}),
		);
		expect(r.status).toBe(0);
		expect(r.out).toContain("#8  [READING] (closed watch)");
		expect(r.out).toContain("eight");
	});

	it("--issue on a number GitHub has no issue for prints the not-gated line", () => {
		const r = run(["--issue", "8"], stubOne("gh: Not Found (HTTP 404)"));
		expect(r.status).toBe(0);
		expect(r.out).toContain("#8 is not an open or `watch:closed` issue");
	});

	it("--issue whose answer carries no state is BROKEN, never the not-gated line (#6132), against --issue reads that one issue directly, never the open list", () => {
		const r = run(
			["--issue", "8"],
			stubOne({ number: 8, body: gatedOn("echo eight") } as unknown as Issue & {
				state: string;
			}),
		);
		expect(r.status).toBe(2);
		expect(r.out).toContain("row 0: field state is not a string");
		expect(r.out).not.toContain("not an open or");
	});

	it("--issue whose read fails otherwise is BROKEN, never the not-gated line", () => {
		const r = run(["--issue", "8"], stubOne("gh: HTTP 502 Bad Gateway"));
		expect(r.status).toBe(2);
		expect(r.out).toContain("HTTP 502");
		expect(r.out).not.toContain("not an open or");
	});

	it.each(["0", "-5", "abc"])(
		"a --timeout of %j is BROKEN, nothing having been checked, asking for a positive number of seconds",
		(bad) => {
			const r = run(["--timeout", bad], stubGh([]));
			expect(r.status).toBe(2);
			expect(r.out).toContain("positive number of seconds");
		},
	);

	it("--issue that is not a number is BROKEN", () => {
		const r = run(["--issue", "abc"], stubGh([]));
		expect(r.status).toBe(2);
		expect(r.out).toContain("takes an issue number");
	});

	it("truncates a long reading in the table, and says how much it cut", () => {
		const long = Array.from({ length: 9 }, (_, i) => `line ${i}`).join("\\n");
		const r = run(
			[],
			stubGh([
				{ number: 7, body: gatedOn(`printf ${shellQuote(`${long}\\n`)}`) },
			]),
		);
		expect(r.out).toContain("line 2");
		expect(r.out).not.toContain("line 3");
		expect(r.out).toContain("+6 more line(s)");
	});

	it("is BROKEN, never a shorter gate list, when an open issue row carries no state (#6132), against prints what a live check command printed, and calls it neither met nor unmet", () => {
		const r = run(
			[],
			stubGh([
				{ number: 8, body: gatedOn("echo eight") },
				{ number: 9, body: gatedOn("echo nine"), state: undefined },
			]),
		);
		expect(r.status).toBe(2);
		expect(r.out).toContain("row 1: field state is not a string");
		expect(r.out).not.toContain("OK:");
	});

	it("SKIPs rather than passing when gh is unavailable", () => {
		const r = run([], stubGh([], { failing: true }));
		expect(r.status).toBe(0);
		expect(r.out).toContain("SKIP");
		expect(r.out).not.toContain("OK:");
	});
});
