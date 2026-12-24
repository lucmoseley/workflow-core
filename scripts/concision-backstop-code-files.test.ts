// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	BIG_CODE,
	backstopFixture,
	ME,
	PARAGRAPH,
	record,
	run,
	write,
} from "./lib/concision-backstop-testkit.ts";

backstopFixture();

describe("a change of only TypeScript module files (#8543)", () => {
	it.each(["scripts/mine.mts", "scripts/mine.cts"])(
		"owes %s a code review",
		(rel) => {
			write(rel, `${BIG_CODE}\n`);
			record(rel, ME);

			expect(run("stop")).toContain(`This session changed code (${rel})`);
		},
	);

	it.each(["scripts/mine.mts", "scripts/mine.cts"])(
		"counts no word of %s as prose",
		(rel) => {
			write(rel, `// ${PARAGRAPH}`);
			record(rel, ME);

			expect(run("stop")).toBeNull();
		},
	);

	it("still counts the same words in a document", () => {
		write("docs/mine.md", PARAGRAPH);
		record("docs/mine.md", ME);

		expect(run("stop")).toContain("net words of prose (docs/mine.md");
	});
});
