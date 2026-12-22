// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	commitAll,
	gitRepo,
	live,
	readListedLocks,
	store,
} from "./lib/arbiter-testkit.ts";
import {
	COMMENT,
	DECISION,
	ME,
	resolveTicketSandbox,
	TRAILER,
} from "./lib/resolve-ticket-testkit.ts";

const {
	sb,

	read,
	setUp,
	run,
	readCalls,
	readWrites,

	claimed,
	readActs,
	readMapLines,
} = resolveTicketSandbox();

describe("a successful resolve", () => {
	it("comments, closes, releases the claim and appends one map line, leaving the assignee", () => {
		setUp();
		const r = run(DECISION);
		expect(r.status).toBe(0);
		expect(JSON.parse(read("comments.json"))[0].body).toBe(
			`${COMMENT.trimEnd()}\n\n**Compactions:** 0 (session ${ME})\n`,
		);
		expect(JSON.parse(read("issue.json"))).toMatchObject({
			state: "closed",
			reason: "completed",
		});
		expect(claimed()).toBe(false);
		expect(readActs()).toEqual(["close acme/widgets#534"]);
		expect(readMapLines()).toEqual(["- #534 — one call resolves"]);
		expect(read("map.md")).toContain("- #530 — neighbour's line");
		expect(readCalls().some((c) => c.includes("assignee"))).toBe(false);
		expect(readCalls().some((c) => c.startsWith("issue edit 534"))).toBe(false);
	});

	it("closes as not planned with no Values, Practice or Outstanding line (#1707, #2325)", () => {
		setUp();
		const r = run(
			[...DECISION, "--reason", "not planned"],
			"Dropped.\n\n**Bound:** read the ticket.\n",
		);
		expect(r.status).toBe(0);
		expect(JSON.parse(read("issue.json")).reason).toBe("not planned");
	});

	it("accepts a comment naming a commit sha that carries a Door line (#895)", () => {
		setUp();
		const r = run(
			DECISION,
			`Done in \`3dd809ef\`.\n\n**Door:** two-way — revert 3dd809ef.\n${TRAILER}none\n**Outstanding:** none.\n`,
		);
		expect(r.status).toBe(0);
	});

	it.each([
		["no sha", "Decided: keep the old shape.\n"],
		["an issue number or a digit run", "Ruled at #1234 and run 12345678.\n"],
		["a hex word of letters alone (#1247)", "The cafebabe was defaced.\n"],
		["a session id", "Seen by session 182bfe06-7681-406e-a5d6-3bc73a946663.\n"],
	])("owes no Door line where the comment names %s (#895)", (_, prose) => {
		setUp();
		expect(
			run(DECISION, `${prose}\n${TRAILER}none\n**Outstanding:** none.\n`)
				.status,
		).toBe(0);
	});

	it("passes a Values line listing house and untraced values (#1707)", () => {
		setUp();
		const r = run(
			DECISION,
			`Done.\n\n${TRAILER}10 tool calls — house: #1684; cap of 3 — untraced — delegated — no goal turns on a retry cap\n**Outstanding:** none.\n`,
		);
		expect(r.status).toBe(0);
	});

	it("exempts a not-planned close naming a sha from the Door line (#895)", () => {
		setUp();
		const r = run(
			[...DECISION, "--reason", "not planned"],
			"Superseded by 3dd809ef.\n\n**Bound:** read the ticket.\n",
		);
		expect(r.status).toBe(0);
	});

	it("releases this session's claims on clean files, naming them, and keeps the one on a dirty file (#3565)", () => {
		setUp();
		gitRepo(sb);
		for (const rel of ["clean.md", "dirty.md", "other.md"])
			fs.writeFileSync(path.join(sb.repo, rel), `${rel}\n`);
		commitAll(sb, "seed");
		const me = live(sb, ME);
		store.acquire("clean.md", me);
		store.acquire("dirty.md", me);
		store.acquire("other.md", live(sb, "sess-other"));
		fs.writeFileSync(path.join(sb.repo, "dirty.md"), "mine\n");
		const r = run(DECISION);
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/^Released clean\.md — /m);
		expect(
			readListedLocks()
				.map((l) => l.path)
				.sort(),
		).toEqual(["dirty.md", "other.md"]);
	});

	it("needs no decision line where the parent is not a map", () => {
		setUp({ parentLabels: ["kind:spec"] });
		expect(run([]).status).toBe(0);
		expect(readWrites().some((c) => c.startsWith("issue edit"))).toBe(false);
	});
});
