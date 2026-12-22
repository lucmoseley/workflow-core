// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkSubject } from "./lib/commit-subject.js";
import {
	buildSubject,
	commitWithM,
	expectRefused,
	git,
	hooks,
	stage,
} from "./lib/commit-subject-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

const readHead = () => git(["rev-parse", "HEAD"]).out.trim();
const viaF = (message: string) => {
	stage();
	const file = path.join(hooks, "msg.txt");
	fs.writeFileSync(file, message);
	return git(["commit", "-q", "-F", file]);
};
const viaEditor = (message: string) => {
	stage();
	const file = path.join(hooks, "msg.txt");
	fs.writeFileSync(file, message);
	const editor = path.join(hooks, "editor.sh");
	fs.writeFileSync(
		editor,
		`#!/bin/sh\ncat ${shellQuote(file)} "$1" > "$1.new" && mv "$1.new" "$1"\n`,
		{ mode: 0o755 },
	);
	return git(["commit", "-q"], { GIT_EDITOR: editor });
};

describe(".husky/commit-msg refuses a subject over 72 characters (#2332)", () => {
	it.each([
		["-m", commitWithM],
		["-F", viaF],
		["the editor", viaEditor],
	])(
		"refuses a 73-character subject on %s, committing nothing",
		(_route, via) => {
			const before = readHead();
			expectRefused(
				via(`${buildSubject(73)}\n\nWhy, in the body.\n`),
				buildSubject(73),
			);
			expect(readHead()).toBe(before);
		},
	);

	it("passes a 72-character subject", () => {
		expect(commitWithM(buildSubject(72)).status).toBe(0);
	});

	it("counts characters, not bytes, so a 72-character subject holding em dashes passes", () => {
		const s = buildSubject(72, "—");
		expect(Buffer.byteLength(s)).toBeGreaterThan(72);
		expect(commitWithM(s).status).toBe(0);
		expectRefused(commitWithM(buildSubject(73, "—")), buildSubject(73, "—"));
	});

	it("skips leading # comment and blank lines to find the subject", () => {
		const r = viaEditor(`# a note\n\n${buildSubject(72)}\n\nBody.\n`);
		expect(r.status, r.out).toBe(0);
		expectRefused(
			viaEditor(`# a note\n\n${buildSubject(73)}\n`),
			buildSubject(73),
		);
	});

	it("drops a #N line typed into the editor, as git's strip cleanup does (#3075)", () => {
		const r = viaEditor(`#2332 ${buildSubject(73)}\n${buildSubject(72)}\n`);
		expect(r.status, r.out).toBe(0);
	});

	it.each([
		["-m", commitWithM],
		["-F", viaF],
	])(
		"measures a subject opening on #N on %s, which git keeps",
		(_route, via) => {
			const s = `#2332 ${buildSubject(73 - 6)}`;
			expectRefused(via(`${s}\n\nBody.\n`), s);
		},
	);

	it("measures the subject alone, not a long body line", () => {
		expect(
			commitWithM(`${buildSubject(40)}\n\n${"y".repeat(200)}\n`).status,
		).toBe(0);
	});

	it("refuses rather than passing a subject when the message file is a directory", () => {
		const r = checkSubject([hooks, "t"]);
		expect(r.code).toBe(1);
		expect(r.stderr).toBe(
			`t: cannot read the commit message file ('${hooks}').\n  Refusing rather than passing a subject nothing has measured (#2332).\n`,
		);
	});

	it("refuses rather than passing a message file it cannot read", () => {
		const r = checkSubject(["/nonexistent/COMMIT_EDITMSG", "t"]);
		expect(r.code).toBe(1);
		expect(r.stderr).toContain("cannot read the commit message file");
	});
});
