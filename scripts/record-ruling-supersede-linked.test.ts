// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildOld,
	readCalls,
	readEntries,
	run,
	seed,
	stubs,
} from "./lib/record-ruling-testkit.ts";

describe("superseding and reversing", () => {
	describe("on a round answered on another tracker repo (#7910)", () => {
		const Link = "https://github.com/acme/gadgets/issues/7#issuecomment-55";
		const Round =
			"❓ **Q3** Keep asking?\n(A) Yes\nConfidence: 50% (40% - 60%). x";
		const thread = (...bodies: string[]) =>
			fs.writeFileSync(
				path.join(stubs, "comments.json"),
				JSON.stringify(
					bodies.map((body, i) => ({
						body,
						html_url: `https://github.com/acme/gadgets/issues/7#issuecomment-${54 + i}`,
						created_at: "2026-12-13T10:00:00Z",
					})),
				),
			);
		const linked = (source = `acme/gadgets#7 Q3 (A), ${Link}`) => [
			"--statement",
			"Judge such rulings yourself.",
			"--words",
			"accepted-option",
			"--pick",
			"deliberate",
			"--source",
			source,
			"--question",
			"3",
			"--supersedes",
			"R1",
			"--build-ticket",
			"77",
		];

		it("supersedes a binding entry where --source links a round he has answered", () => {
			seed([buildOld()]);
			thread("opening", Round, "Stop asking me to confirm rulings.");
			const r = run(linked());
			expect(r.stderr).toBe("");
			expect(r.status).toBe(0);
			expect(readEntries().map((e) => [e.id, e.supersedes])).toEqual([
				["R12-1", ["R1"]],
			]);
			expect(readCalls().find((c) => c.read)?.read).toBe(
				"repos/acme/gadgets/issues/7/comments",
			);
		});

		it.each([
			["no reply follows it", ["opening", Round], "no reply follows"],
			[
				"it carries no round marker",
				["opening", "plain", "reply"],
				"carries no round marker",
			],
			[
				"it asks another question",
				["opening", Round.replace("Q3", "Q4"), "reply"],
				"asks no Q3",
			],
			[
				"the next comment is another round",
				["opening", Round, Round.replace("Q3", "Q1"), "reply"],
				"is another round, not a reply",
			],
		])("refuses where %s", (_, bodies, why) => {
			seed([buildOld()]);
			thread(...bodies);
			const r = run(linked());
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(why);
			expect(r.stderr).toContain("R1 is a binding ruling");
			expect(readEntries().map((e) => e.id)).toEqual(["R1"]);
		});

		it("reads a round on a pull request, its owner in any case", () => {
			seed([buildOld()]);
			thread("opening", Round, "reply");
			const r = run(
				linked(
					"x Q3 (A), https://github.com/Acme/gadgets/pull/7#issuecomment-55",
				),
			);
			expect(r.status).toBe(0);
			expect(readEntries().map((e) => e.id)).toEqual(["R12-1"]);
		});

		it("says nothing of --source where it holds no comment link", () => {
			seed([buildOld()]);
			const r = run(linked("acme/gadgets#7 Q3 (A)"));
			expect(r.status).toBe(2);
			expect(r.stderr).not.toContain("--source backs no answered round");
			expect(readCalls().some((c) => c.read)).toBe(false);
		});

		it("refuses a link outside the tracker's owner, reading nothing", () => {
			seed([buildOld()]);
			const r = run(
				linked(
					"x Q3 (A), https://github.com/other/gadgets/issues/7#issuecomment-55",
				),
			);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("other/gadgets is not a acme tracker");
			expect(readCalls().some((c) => c.read)).toBe(false);
		});

		it("refuses where the comments cannot be read", () => {
			seed([buildOld()]);
			const r = run(linked());
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("acme/gadgets#7's comments were not read");
		});
	});
});
