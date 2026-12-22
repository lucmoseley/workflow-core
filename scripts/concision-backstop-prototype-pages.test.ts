// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	backstopFixture,
	ME,
	PARAGRAPH,
	record,
	run,
	write,
} from "./lib/concision-backstop-testkit.ts";

backstopFixture();

describe("the prose set — prototype pages (#8233)", () => {
	it.each([
		"prototypes/suspect-card.html",
		"site/prototype-ui/variants/a.html",
		"site/card-prototype.html",
	])("bills no prose for the prototype page %s (#8233)", (rel) => {
		write(rel, PARAGRAPH);
		record(rel, ME);

		expect(run("stop")).toBeNull();
	});

	it.each(["site/chapter.html", ".claude/skills/prototype/SKILL.md"])(
		"still bills %s, prose beside no prototype page (#8233)",
		(rel) => {
			write(rel, PARAGRAPH);
			record(rel, ME);

			expect(run("stop")).toContain(`net words of prose (${rel}`);
		},
	);
});
