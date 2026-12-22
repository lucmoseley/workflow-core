// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildCard,
	roadmapHtml,
} from "../.claude/skills/roadmap-edit/scripts/roadmap-fixture.ts";
import {
	dir,
	fixture,
	installSweepRepo,
	run,
} from "./lib/cleared-trackers-testkit.ts";
import {
	LABEL as ROADMAP_LABEL,
	TITLE as ROADMAP_TITLE,
} from "./report-roadmap-ceilings.js";

installSweepRepo();

const ROADMAP_ISSUE = {
	number: 3334,
	title: ROADMAP_TITLE,
	label: ROADMAP_LABEL,
};

const writeRoadmap = (cards: Parameters<typeof buildCard>[0][]) =>
	fs.writeFileSync(
		path.join(dir, "docs/reference-roadmap.html"),
		roadmapHtml(cards.map((c) => buildCard(c))),
	);

describe("check-cleared-trackers", () => {
	it("reports the roadmap-ceilings tracker cleared once every card is under ceiling", () => {
		fixture();
		writeRoadmap([{ id: "fine" }]);
		const r = run([ROADMAP_ISSUE]);
		expect(r.out).toContain("CLEARED TRACKER (");
		expect(r.out).toContain(ROADMAP_TITLE);
	});

	it("does not report the roadmap-ceilings tracker cleared while a card is over ceiling", () => {
		fixture();
		writeRoadmap([{ id: "over", b: new Array(260).fill("w").join(" ") }]);
		const r = run([ROADMAP_ISSUE]);
		expect(r.out).not.toContain("CLEARED TRACKER (");
	});

	it("reports the roadmap-ceilings tracker cleared when every over-ceiling row is capOk-exempt", () => {
		fixture();
		writeRoadmap([
			{ id: "over", b: new Array(260).fill("w").join(" "), capOk: { b: 3368 } },
		]);
		const r = run([ROADMAP_ISSUE]);
		expect(r.out).toContain("CLEARED TRACKER (");
		expect(r.out).toContain(ROADMAP_TITLE);
	});

	it("reports the roadmap-ceilings tracker unreadable when the roadmap is missing", () => {
		fixture();
		const r = run([ROADMAP_ISSUE]);
		expect(r.out).toContain("UNREADABLE CONDITION (");
		expect(r.out).not.toContain("CLEARED TRACKER (");
	});
});
