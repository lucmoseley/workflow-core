// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubGhScript } from "./gh-stub.ts";
import { shellQuote } from "./sh-quote.mts";
import { findTrackingIssue, openTrackingIssue } from "./tracking-issue.js";

const FAKE = path.join(__dirname, "gh-issues-fake.js");

let dir: string;
let log: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "tracking-issue-"));
	log = path.join(dir, "gh.log");
	const rows = path.join(dir, "rows.json");
	fs.writeFileSync(
		rows,
		JSON.stringify([
			{ number: 3, title: "T", labels: ["x:y"], pull_request: {} },
			{
				number: 1,
				title: "T",
				labels: ["x:y"],
				closedAt: null,
				createdAt: "2026-09-03T00:00:00Z",
			},
			{ number: 2, title: "T", labels: [], closedAt: null },
			{
				number: 4,
				title: "Closed",
				labels: ["x:y"],
				closedAt: "2026-10-01T00:00:00Z",
				createdAt: "2026-09-02T00:00:00Z",
			},
		]),
	);
	const { env } = stubGhScript(
		dir,
		`#!/bin/sh\nprintf '%s\\n' "$*" >> ${shellQuote(log)}\nexec node ${shellQuote(FAKE)} ${shellQuote(rows)} "$@"\n`,
	);
	vi.stubEnv("WFC_GH", env.WFC_GH);
});
afterEach(() => {
	vi.unstubAllEnvs();
	fs.rmSync(dir, { recursive: true, force: true });
});

const calls = () => fs.readFileSync(log, "utf8").trim().split("\n");

describe("a labelled tracking-issue read (#6110)", () => {
	it("reads the named repo's REST issues endpoint on the label, never gh issue list", () => {
		expect(
			openTrackingIssue({ title: "T", label: "x:y", repo: "o/r" }),
		).toEqual({
			number: 1,
			title: "T",
			labels: ["x:y"],
			closedAt: null,
			createdAt: "2026-09-03T00:00:00Z",
		});
		expect(calls()).toEqual([
			"api repos/o/r/issues -X GET -f state=open -f per_page=100 -f labels=x:y --paginate --slurp",
		]);
	});

	it("maps closed_at and created_at onto the row, and drops pull requests", () => {
		expect(findTrackingIssue({ title: "Closed", label: "x:y" }, "all")).toEqual(
			{
				number: 4,
				title: "Closed",
				labels: ["x:y"],
				closedAt: "2026-10-01T00:00:00Z",
				createdAt: "2026-09-02T00:00:00Z",
			},
		);
		expect(findTrackingIssue({ title: "T", label: "x:y" }, "all")?.number).toBe(
			1,
		);
		expect(calls()[0]).toContain("api repos/{owner}/{repo}/issues");
	});
});
