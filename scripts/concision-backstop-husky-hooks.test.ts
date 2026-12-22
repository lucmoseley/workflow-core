// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	backstopFixture,
	git,
	ME,
	markersDir,
	PARAGRAPH,
	record,
	run,
	write,
} from "./lib/concision-backstop-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

backstopFixture();

describe("the Husky hooks are code — mantahostels#2779", () => {
	const hookNames = [
		"pre-commit",
		"prepare-commit-msg",
		"commit-msg",
		"pre-merge-commit",
		"pre-applypatch",
		"post-commit",
		"pre-push",
	];

	const hookBody = [
		"#!/usr/bin/env sh",
		...Array.from(
			{ length: 30 },
			(_, i) => `echo ${shellQuote(`gate ${i} of the stack`)}`,
		),
	].join("\n");

	const wroteHook = (name: string) => {
		write(`.husky/${name}`, `${hookBody}\n`);
		record(`.husky/${name}`, ME);
	};

	it.each(hookNames)("counts .husky/%s as code, and not as prose", (name) => {
		wroteHook(name);

		const reason = run("stop") ?? "";
		expect(reason).toContain("code-review");
		expect(reason).toContain(`.husky/${name}`);
		expect(reason).not.toContain("words of prose");
	});

	it("counts an edit to a hook already committed", () => {
		write(".husky/pre-commit", "#!/usr/bin/env sh\necho one\n");
		git("add", ".husky/pre-commit");
		git("commit", "-qm", "a hook to edit", "--", ".husky/pre-commit");
		fs.rmSync(path.join(markersDir(), `.concision-base-${ME}`));
		run("start");
		wroteHook("pre-commit");

		const reason = run("stop") ?? "";
		expect(reason).toContain("code-review");
		expect(reason).toContain(".husky/pre-commit");
		expect(reason).not.toContain("words of prose");
	});

	it("leaves an extensionless file elsewhere on the prose signal", () => {
		write("docs/RUNBOOK", PARAGRAPH);
		record("docs/RUNBOOK", ME);

		expect(run("stop") ?? "").toContain("words of prose");
	});
});
