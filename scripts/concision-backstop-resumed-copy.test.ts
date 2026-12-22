// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildAgentsBranch, buildJobRow } from "./lib/agents-stop-fake.ts";
import { writeClaudeStub } from "./lib/claude-stub.ts";
import {
	backstopFixture,
	dir,
	git,
	ME,
	markersDir,
	OTHER,
	PARAGRAPH,
	record,
	repo,
	run,
	write,
} from "./lib/concision-backstop-testkit.ts";
import { movePassMarkers } from "./lib/move-pass-markers.js";

backstopFixture();

describe("a copy a refill-loop resume started under a new id (#4105)", () => {
	afterEach(() => vi.unstubAllEnvs());

	const passFinishedByPastId = () =>
		fs.writeFileSync(
			path.join(markersDir(), `.concision-pass-${ME}`),
			`base=${git("rev-parse", "HEAD").trim()}\nfindings=1\n`,
		);
	const stopCopyAfterProse = () => {
		run("start", OTHER);
		write("docs/mine.md", PARAGRAPH);
		record("docs/mine.md", OTHER);
		return run("stop", OTHER);
	};

	it("owes the pass where the marker stayed under the past id", () => {
		passFinishedByPastId();
		expect(stopCopyAfterProse()).toContain("has not run a concision pass");
	});

	it("owes no concision pass its past id finished, the markers moved at the resume", () => {
		passFinishedByPastId();
		const bin = path.join(dir, "claude-agents");
		writeClaudeStub(bin, [
			buildAgentsBranch([buildJobRow("copy", "working", { sessionId: OTHER })]),
		]);
		vi.stubEnv("WFC_CLAUDE_BIN", bin);
		vi.stubEnv("CLAUDE_CODE_SESSION_ID", "");
		const left = movePassMarkers(repo, ME, OTHER);
		expect(left).toBeNull();
		expect(stopCopyAfterProse()).toBeNull();
	});
});
