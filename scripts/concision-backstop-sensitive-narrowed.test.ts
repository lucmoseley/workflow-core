// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { declare } from "./lib/concision-backstop-sensitive-testkit.ts";
import {
	backstopFixture,
	cfg,
	git,
	ME,
	markersDir,
	record,
	run,
	write,
} from "./lib/concision-backstop-testkit.ts";
import { readGuardErrorsLog } from "./lib/guard-errors-log-testkit.ts";

// code-edges loads: lib/workflow-core-config.js

backstopFixture();

describe("a declared sensitive glob owes the escalated tier at any size — #1618", () => {
	describe("a change narrowing the declaration since the start point", () => {
		const DeclarationPath = ".claude/workflow-core.json";
		const startAfter = (body: () => void) => {
			body();
			git("add", DeclarationPath);
			git("commit", "-qm", "declaration", "--", DeclarationPath);
			fs.writeFileSync(
				path.join(markersDir(), `.concision-base-${ME}`),
				git("rev-parse", "HEAD").trim(),
			);
		};

		it.each([
			["dropping the glob", () => declare([])],
			[
				"declaring none",
				() => write(DeclarationPath, JSON.stringify({ sensitivePaths: [] })),
			],
		])("names the escalated tier and the area on %s", (_, narrow) => {
			startAfter(() => declare(["supabase/migrations/**"]));
			narrow();
			record(DeclarationPath, ME);

			const reason = run("stop") ?? "";
			expect(reason).toContain("`escalated` review tier is owed");
			expect(reason).toContain("declared sensitive paths (RLS)");
			expect(reason).toContain(DeclarationPath);
		});

		it("names the escalated tier on an area committed since the start point and dropped from the working copy", () => {
			declare(["supabase/migrations/**"]);
			git("add", DeclarationPath);
			git("commit", "-qm", "declaration", "--", DeclarationPath);
			declare([]);
			record(DeclarationPath, ME);

			expect(run("stop") ?? "").toContain("`escalated` review tier is owed");
		});

		it("stays silent on a change keeping every glob", () => {
			startAfter(() => declare(["supabase/migrations/**"]));
			declare(["supabase/migrations/**", "app/money/**"]);
			record(DeclarationPath, ME);

			expect(run("stop")).toBeNull();
		});

		it("logs a start-point copy that will not read", () => {
			startAfter(() => write(DeclarationPath, "{ not json"));
			declare([]);
			record(DeclarationPath, ME);

			run("stop");
			expect(readGuardErrorsLog(cfg)).toContain(
				"did not read — a narrowing of it checked only as far as it read: BROKEN: ",
			);
		});
	});
});
