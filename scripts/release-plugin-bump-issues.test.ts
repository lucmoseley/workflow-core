// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	buildBump,
	fileBumps,
	withBumpStub,
} from "./lib/release-plugin-bump-testkit.ts";
import "./lib/release-plugin-testkit.ts";

describe("release-plugin", () => {
	it("files one bump issue per adopter tracker, labelled for /pick-next, urgent and its origin", () =>
		withBumpStub("[]", (gh, calls) => {
			const r = fileBumps(gh, ["lucmoseley/workflow-core-dryrun-adopter"]);
			expect(r.status).toBe(0);
			expect(r.stdout).toContain(
				"filed bump issues: lucmoseley/workflow-core-dryrun-adopter",
			);
			expect(calls()).toContain(
				"api --method POST repos/lucmoseley/workflow-core-dryrun-adopter/issues",
			);
			expect(calls()).toContain("title=Bump workflow-core to v2.3.4");
			expect(calls()).toContain("run the install commands and the accept");
			expect(calls()).toContain("labels[]=takes:implement");
			expect(calls()).toContain("labels[]=urgent");
			expect(calls()).toContain("labels[]=origin:release-bump");
			expect(calls()).not.toContain("dependencies/blocked_by");
			expect(calls()).not.toContain("issue close");
		}));

	it("exits 0 where every bump issue files cleanly", () =>
		withBumpStub("[]", (gh) => {
			const r = fileBumps(gh, ["adopter-a/repo", "adopter-c/repo"]);
			expect(r.status).toBe(0);
			expect(r.stdout).toContain(
				"filed bump issues: adopter-a/repo, adopter-c/repo",
			);
			expect(r.stdout).not.toContain("failed bump issues");
		}));

	it("closes each unassigned older bump as a duplicate of the new one, which names them (#5538)", () =>
		withBumpStub(
			JSON.stringify([
				buildBump(91, "v2.3.2"),
				buildBump(92, "v2.3.3"),
				{ ...buildBump(93, "x"), title: "Weekly retro due" },
				{ ...buildBump(94, "v2.3.3"), pull_request: {} },
			]),
			(gh, calls) => {
				const r = fileBumps(gh, ["o/r"]);
				expect(r.stderr).toBe("");
				expect(r.status).toBe(0);
				expect(calls()).toContain(
					"It supersedes #91, #92: the walk runs their notes too.",
				);
				for (const n of [91, 92])
					expect(calls()).toContain(
						`issue close ${n} --repo o/r --duplicate-of 100 --comment Superseded by #100, Bump workflow-core to v2.3.4: its walk runs this note too.`,
					);
				expect(calls()).not.toContain("issue close 93");
				expect(calls()).not.toContain("issue close 94");
				expect(calls()).not.toContain("dependencies/blocked_by");
			},
		));

	it("blocks the new bump on an assigned older one, which may already be walking (#2562)", () =>
		withBumpStub(
			JSON.stringify([buildBump(91, "v2.3.2", ["someone"])]),
			(gh, calls) => {
				const r = fileBumps(gh, ["o/r"]);
				expect(r.status).toBe(0);
				expect(calls()).toContain(
					"api --method POST repos/o/r/issues/100/dependencies/blocked_by -F issue_id=9100",
				);
				expect(calls()).not.toContain("issues/91/dependencies");
				expect(calls()).not.toContain("issue close");
			},
		));
});
