import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stubGhScript } from "./gh-stub";
import { readIssueStrict } from "./issue-hold.js";
import { shellQuote } from "./sh-quote.js";

let tmp: string;

beforeEach(() => {
	tmp = fs.mkdtempSync(path.join(os.tmpdir(), "issue-hold-"));
});

afterEach(() => {
	vi.unstubAllEnvs();
	fs.rmSync(tmp, { recursive: true, force: true });
});

const answering = (issue: object) =>
	vi.stubEnv(
		"WFC_GH",
		stubGhScript(
			tmp,
			`#!/bin/sh\nprintf '%s' ${shellQuote(JSON.stringify([issue]))}\n`,
		).gh,
	);

it("reads an issue answer with no state as unreadable, never as an open blocker, against reading one carrying its state (#6093)", async () => {
	answering({ number: 5, title: "a blocker" });
	expect(await readIssueStrict({ repo: "o/r", number: 5 })).toEqual({
		ok: false,
		error: "an answer with no state",
	});
});

it("reads an issue answer carrying its state", async () => {
	answering({ number: 5, state: "open" });
	expect(await readIssueStrict({ repo: "o/r", number: 5 })).toEqual({
		ok: true,
		issue: { number: 5, state: "open" },
	});
});
