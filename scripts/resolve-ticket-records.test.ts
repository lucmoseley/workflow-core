// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { hostFindingsStore } from "./lib/findings-log-store.mts";
import {
	COMMENT,
	DECISION,
	ME,
	resolveTicketSandbox,
} from "./lib/resolve-ticket-testkit.ts";

const {
	sb,

	read,
	setUp,
	run,
} = resolveTicketSandbox();

describe("the **Compactions:** line", () => {
	const lastPosted = () => JSON.parse(read("comments.json")).at(-1).body;
	const compacted = (keys: string[]) => {
		const dir = path.join(sb.repo, ".claude", "tmp", "markers");
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(
			path.join(dir, `.session-ceiling-compactions-${ME}`),
			`${keys.join("\n")}\n`,
		);
	};

	it("ends a kind:ticket's comment with this session's autocompaction count", () => {
		setUp();
		compacted(["c1", "c2", "pending:2026-11-05T00:00:00Z"]);
		expect(run(DECISION).status).toBe(0);
		expect(lastPosted()).toBe(
			`${COMMENT.trimEnd()}\n\n**Compactions:** 3 (session ${ME})\n`,
		);
	});

	it("writes 0 for a session that never autocompacted", () => {
		setUp();
		expect(run(DECISION).status).toBe(0);
		expect(
			lastPosted().endsWith(`
**Compactions:** 0 (session ${ME})
`),
		).toBe(true);
	});

	it("writes no line on an issue that is not a kind:ticket", () => {
		setUp({ labels: ["takes:implement", "kind:spec"], body: "Spec.\n" });
		compacted(["c1"]);
		expect(run(DECISION).status).toBe(0);
		expect(lastPosted()).toBe(COMMENT);
	});

	it("keeps this session's line where the comment already carries it", () => {
		setUp();
		compacted(["c1"]);
		const own = `${COMMENT}**Compactions:** 7 (session ${ME})\n`;
		expect(run(DECISION, own).status).toBe(0);
		expect(lastPosted()).toBe(own);
	});

	it("adds its own line beside one quoted from another session (#4410)", () => {
		setUp();
		compacted(["c1"]);
		const quoted = `${COMMENT}**Compactions:** 10 (session sess-before)\n`;
		expect(run(DECISION, quoted).status).toBe(0);
		expect(lastPosted()).toBe(
			`${quoted.trimEnd()}\n\n**Compactions:** 1 (session ${ME})\n`,
		);
	});
});

describe("the findings log's close events (#8129)", () => {
	const closes = () =>
		hostFindingsStore("acme/widgets")
			.read(Date.now())
			.filter((e) => e.type === "closed");

	it("records a close for each fingerprint and the subsystem the body names, with its reason", () => {
		setUp({
			body: "**Subsystem:** `shell-parse`\n\n- **Fingerprint:** `scripts/lib/shell-parse.js a defect`\n- **Fingerprint:** `scripts/lib/shell-parse.js b tidy`\n",
		});
		const r = run(
			[...DECISION, "--reason", "not planned"],
			"Dropped.\n\n**Bound:** read the ticket.\n",
		);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			"#534: the findings log records its close, not planned, for `shell-parse`, `scripts/lib/shell-parse.js a defect`, `scripts/lib/shell-parse.js b tidy`.",
		);
		expect(closes()).toMatchObject([
			{ subsystem: "shell-parse", ticket: 534, reason: "not-planned" },
			{
				fingerprint: "scripts/lib/shell-parse.js a defect",
				reason: "not-planned",
			},
			{
				fingerprint: "scripts/lib/shell-parse.js b tidy",
				reason: "not-planned",
			},
		]);
	});

	it("records nothing for a body with no fingerprint or subsystem line", () => {
		setUp();
		expect(run(DECISION).status).toBe(0);
		expect(closes()).toEqual([]);
	});

	it("records a close for the subsystem only when the comment says not a class (#8166)", () => {
		setUp({
			body: "**Subsystem:** `shell-parse`\n\n- **Fingerprint:** `scripts/lib/shell-parse.js a defect`\n",
		});
		const r = run(
			[...DECISION, "--reason", "not planned"],
			"**Not a class:** the members share only a glob.\n\n**Bound:** read the ticket.\n",
		);
		expect(r.status).toBe(0);
		expect(closes()).toMatchObject([
			{ subsystem: "shell-parse", ticket: 534, reason: "not-planned" },
		]);
		expect(closes()).toHaveLength(1);
	});

	it("refuses a not-a-class line on a ticket with no subsystem line (#8166)", () => {
		setUp({
			body: "- **Fingerprint:** `scripts/lib/shell-parse.js a defect`\n",
		});
		const r = run(
			[...DECISION, "--reason", "not planned"],
			"**Not a class:** nothing shared.\n\n**Bound:** read the ticket.\n",
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("is no class ticket");
		expect(r.stderr).toContain("Drop the line.");
		expect(closes()).toEqual([]);
	});
});
