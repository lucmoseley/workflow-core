import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stubGhScript } from "./gh-stub.ts";
import { readIssueStrict, readPaidHold } from "./issue-hold.js";
import { shellQuote } from "./sh-quote.mts";

let tmp: string;

beforeEach(() => {
	tmp = fs.mkdtempSync(path.join(os.tmpdir(), "issue-hold-"));
});

afterEach(() => {
	vi.unstubAllEnvs();
	fs.rmSync(tmp, { recursive: true, force: true });
});

const answeringPage = (page: unknown[]) =>
	vi.stubEnv(
		"WFC_GH",
		stubGhScript(
			tmp,
			`#!/bin/sh\nprintf '%s' ${shellQuote(JSON.stringify([page]))}\n`,
		).gh,
	);

const answering = (issue: object) => answeringPage([issue]);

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

const at = {
	openLocal: new Set<number>(),
	ownRepo: null,
	readIssue: readIssueStrict,
};

it("reads a blocker list holding a non-object row as unreadable, never as not held (#6132)", async () => {
	answeringPage([{ number: 2, state: "closed" }, "junk"]);
	expect(await readPaidHold({ number: 9, body: "" }, at)).toMatchObject({
		ok: false,
		what: expect.stringContaining("row 1 is not an object"),
	});
});

it("reads a blocker row with no state as unreadable, never as not held (#6132)", async () => {
	answeringPage([{ number: 2 }]);
	expect(await readPaidHold({ number: 9, body: "" }, at)).toMatchObject({
		ok: false,
		what: expect.stringContaining("row 0: field state is not a string"),
	});
});

it("reads a clean blocker list with every blocker closed as not held", async () => {
	answeringPage([{ number: 2, state: "closed" }]);
	expect(await readPaidHold({ number: 9, body: "" }, at)).toEqual({
		ok: true,
		held: false,
	});
});
