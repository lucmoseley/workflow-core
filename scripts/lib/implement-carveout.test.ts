// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	isAdjacent,
	isHardCarveOut,
	scanSession,
} from "./implement-carveout.js";

const ORIGINAL_EIGHT = [
	"scripts/guard-",
	".husky/",
	"CLAUDE.md",
	"AGENTS.md",
	"docs/working-contract.md",
	"docs/doc-map.md",
	".claude/settings.json",
	"scripts/session-arbiter",
];

function originalHardCarveOut(paths: string[]): boolean {
	return paths.some((p) => ORIGINAL_EIGHT.some((h) => p.includes(h)));
}

describe("isHardCarveOut — original eight items still match", () => {
	it("matches each of mantahostels#1334's original substrings", () => {
		expect(isHardCarveOut(["scripts/guard-file-claim.sh"]).hit).toBe(true);
		expect(isHardCarveOut([".husky/pre-commit"]).hit).toBe(true);
		expect(isHardCarveOut(["CLAUDE.md"]).hit).toBe(true);
		expect(isHardCarveOut(["AGENTS.md"]).hit).toBe(true);
		expect(isHardCarveOut(["docs/working-contract.md"]).hit).toBe(true);
		expect(isHardCarveOut(["docs/doc-map.md"]).hit).toBe(true);
		expect(isHardCarveOut([".claude/settings.json"]).hit).toBe(true);
		expect(isHardCarveOut(["scripts/session-arbiter.js"]).hit).toBe(true);
	});

	it("does not match an unrelated product path", () => {
		expect(isHardCarveOut(["app/page.tsx"]).hit).toBe(false);
		expect(isHardCarveOut(["components/Nav.tsx"]).hit).toBe(false);
	});
});

describe("isHardCarveOut — mantahostels#2462's widened rules", () => {
	const cases: [string, string][] = [
		["scripts/lib/*", "scripts/lib/guard-log.sh"],
		["scripts/lib/*", "scripts/lib/arbiter-store.js"],
		["scripts/lib/*", "scripts/lib/doc-map.js"],
		["scripts/check-*.js", "scripts/check-doc-map.js"],
		["docs/agents/*", "docs/agents/issue-tracker.md"],
		["docs/*.json", "docs/doc-map-restatements.json"],
		["docs/environment.md", "docs/environment.md"],
		[".claude/skills/*", ".claude/skills/pick-next/SKILL.md"],
		[".github/workflows/*", ".github/workflows/document-guards.yml"],
	];

	for (const [rule, samplePath] of cases) {
		it(`${rule} — ${samplePath} now hits, and missed the original list`, () => {
			expect(isHardCarveOut([samplePath]).hit).toBe(true);
			expect(originalHardCarveOut([samplePath])).toBe(false);
		});
	}

	it("docs/*.json only matches a direct child of docs/, not a nested one", () => {
		expect(isHardCarveOut(["docs/research/foo.json"]).hit).toBe(false);
	});

	it("scripts/check-*.js does not match a nested checks directory", () => {
		expect(isHardCarveOut(["scripts/nested/check-foo.js"]).hit).toBe(false);
	});

	it("does not widen to docs/research/, which mixes machinery notes with real business/legal research", () => {
		expect(
			isHardCarveOut(["docs/research/consent-notice-language.md"]).hit,
		).toBe(false);
	});

	it("reports which path and rule matched", () => {
		const r = isHardCarveOut(["app/page.tsx", "docs/agents/issue-tracker.md"]);
		expect(r).toEqual({
			hit: true,
			path: "docs/agents/issue-tracker.md",
			rule: "docs/agents/*",
		});
	});
});

describe("isAdjacent — unchanged by mantahostels#2462", () => {
	it("still matches only the two mantahostels#1334 Q3 adjacent paths", () => {
		expect(isAdjacent([".claude/settings.json"]).hit).toBe(true);
		expect(isAdjacent(["scripts/session-arbiter.js"]).hit).toBe(true);
	});

	it("does not match a widened hard-list-only path", () => {
		expect(isAdjacent(["docs/agents/issue-tracker.md"]).hit).toBe(false);
	});
});

describe("the paths a session committed", () => {
	function committed(commitCmd: string): string[] {
		return scanSession(buildAssistantLine("claude-opus-4", commitCmd)).paths;
	}

	it("pulls pathspecs after -- from a git commit -m command", () => {
		expect(
			committed(
				'git commit -m "fix thing" -- scripts/foo.js scripts/foo.test.ts',
			),
		).toEqual(["scripts/foo.js", "scripts/foo.test.ts"]);
	});

	it("strips surrounding quotes from a path token", () => {
		expect(committed('git commit -m "x" -- "app/page.tsx"')).toEqual([
			"app/page.tsx",
		]);
	});

	it("returns nothing for a commit command with no -- pathspec", () => {
		expect(committed('git commit -m "x"')).toEqual([]);
	});
});

function line(record: Record<string, unknown>): string {
	return JSON.stringify(record);
}

function buildCommandLine(command: string, timestamp: string): string {
	return line({
		type: "user",
		timestamp,
		message: {
			content: [
				{ type: "text", text: `<command-name>/${command}</command-name>` },
			],
		},
	});
}

function buildAssistantLine(model: string, commitCmd?: string): string {
	const content: unknown[] = [];
	if (commitCmd)
		content.push({
			type: "tool_use",
			name: "Bash",
			input: { command: commitCmd },
		});
	return line({ type: "assistant", message: { model, content } });
}

describe("scanSession", () => {
	it("reads the command, model tier and committed paths from a fake transcript", () => {
		const text = [
			buildCommandLine("implement", "2026-08-26T00:00:00Z"),
			buildAssistantLine(
				"claude-opus-4",
				'git commit -m "x" -- scripts/foo.js docs/agents/bar.md',
			),
		].join("\n");
		const s = scanSession(text);
		expect(s.command).toBe("implement");
		expect(s.model).toBe("opus");
		expect(s.paths).toEqual(["scripts/foo.js", "docs/agents/bar.md"]);
		expect(s.startedAt).toBe(Date.parse("2026-08-26T00:00:00Z"));
		expect(s.capped).toBe(false);
	});

	it("reports mixed where the session ran on both tiers", () => {
		const text = [
			buildCommandLine("implement", "2026-08-26T00:00:00Z"),
			buildAssistantLine("claude-sonnet-4"),
			buildAssistantLine("claude-opus-4"),
		].join("\n");
		expect(scanSession(text).model).toBe("mixed");
	});

	it("reports unknown model and null start for a transcript with neither", () => {
		const s = scanSession(buildCommandLine("implement", "not-a-date"));
		expect(s.model).toBe("unknown");
		expect(s.startedAt).toBeNull();
	});

	it("reports capped when the head read ends with no <command-name> block", () => {
		const padding = "x".repeat(1024 * 1024);
		const s = scanSession(padding);
		expect(s.command).toBeNull();
		expect(s.capped).toBe(true);
	});

	it("does not throw on a half-written line", () => {
		expect(() =>
			scanSession(
				`${buildCommandLine("implement", "2026-08-26T00:00:00Z")}\n{"type":"asse`,
			),
		).not.toThrow();
	});
});
