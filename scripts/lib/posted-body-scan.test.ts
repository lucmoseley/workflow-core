// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { escapeRe } from "./regex-group.mts";

const ROOT = path.join(__dirname, "..", "..");

const POSTED_BUILDERS: Record<string, string[]> = {
	"scripts/repo-checks.js": ["buildStandingBody"],
	"scripts/lib/repo-checks-reading.js": ["buildHandCommand"],
	"scripts/lib/orphan-filings.js": ["buildWaysOut"],
	"scripts/lib/worktree-reaper.js": ["buildSnapshotGone"],
	"scripts/check-orphaned-edits.js": ["buildCommands", "buildWorktreeIssue"],
	"scripts/lib/queue-alert.js": ["buildAlertBody"],
	"scripts/lib/drop-evidence.js": ["buildReanchorRoute", "buildDropEvidence"],
	"scripts/lib/peak-tripwire.js": ["rearmCommands"],
	"scripts/lib/earlyoom-kills.js": ["buildIncidentBody"],
	"scripts/lib/process-runaways.js": ["buildEpisodeBody"],
	"scripts/remove-orphaned-worktree.js": ["closeFiling"],
	"scripts/report-release-due.js": ["buildBody", "buildLandedBody"],
	"scripts/report-stale-run-stamp.js": ["buildBody"],
	"scripts/report-suite-queue-wait.js": ["reading"],
	"scripts/report-round-check-reading.js": [
		"REMEDY",
		"CLASS_STEP",
		"buildReadingBody",
	],
	"scripts/lib/rescue-takeover.js": ["buildTakeoverComment"],
	"scripts/lib/refill-retire.js": ["buildGiveUpFix"],
	"scripts/lib/repo-holds.js": ["buildProbeIssueBody"],
};

const TOP_LEVEL =
	/^(?:\/\*\*|\/\/|(?:async )?function |const |let |module\.exports)/m;

function builderSource(text: string, name: string): string | null {
	const head = new RegExp(
		`^(?:(?:async )?function ${escapeRe(name)}\\(|const ${escapeRe(name)} =)`,
		"m",
	).exec(text);
	if (!head) return null;
	const rest = text.slice(head.index + head[0].length);
	const end = TOP_LEVEL.exec(rest.slice(rest.indexOf("\n") + 1));
	return end ? rest.slice(0, rest.indexOf("\n") + 1 + end.index) : rest;
}

const MACHINE_SPELLED =
	/(?:[sS]criptPath|docPath|[cC]orePath)\(|\bnode scripts\//;

describe("text a shipped script posts to the tracker (#7288)", () => {
	const builders = Object.entries(POSTED_BUILDERS).flatMap(([rel, names]) => {
		const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
		return names.map((name) => ({
			at: `${rel} ${name}`,
			source: builderSource(text, name),
		}));
	});

	it("finds every listed builder", () => {
		expect(builders.filter((b) => b.source === null).map((b) => b.at)).toEqual(
			[],
		);
	});

	it("spells no command or doc through this machine's path", () => {
		expect(
			builders
				.filter((b) => b.source !== null && MACHINE_SPELLED.test(b.source))
				.map((b) => b.at),
		).toEqual([]);
	});

	it("refuses the absolute spellings as well as scriptPath", () => {
		expect(MACHINE_SPELLED.test("absoluteScriptPath(name, env)")).toBe(true);
		expect(MACHINE_SPELLED.test("absoluteCorePath(rel, env)")).toBe(true);
	});

	it("catches a builder that reverts to docPath, and reads no further than it", () => {
		const reverted =
			'function buildX() {\n\treturn docPath("a.md");\n}\nconst y = docPath("b.md");\n';
		expect(builderSource(reverted, "buildX")).toBe(
			') {\n\treturn docPath("a.md");\n}\n',
		);
		expect(MACHINE_SPELLED.test(builderSource(reverted, "buildX") ?? "")).toBe(
			true,
		);
	});
});
