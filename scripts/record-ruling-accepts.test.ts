// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DECLINES_REL } from "./lib/declines.mts";
import { transcriptPath as seatTranscriptPath } from "./lib/project-slug.js";
import {
	dir,
	RULING,
	readEntries,
	readLastCommit,
	run,
	stubs,
	writeFile,
} from "./lib/record-ruling-testkit.ts";

const buildRow = (id: string, acceptedBy = "") => ({
	id,
	ticket: Number(id.slice(1).split("-")[0]),
	paths: ["site/suspects.html"],
	route: "code-review",
	finding: `finding ${id}`,
	disposition: "declined",
	reason: "costs more than it saves",
	acceptedBy,
	date: "2026-12-21",
});

const seedDeclines = (...rows: object[]) => {
	writeFile(DECLINES_REL, rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
	execFileSync("git", ["add", "."], { cwd: dir });
	execFileSync("git", ["commit", "-qm", "declines"], { cwd: dir });
};

const readDeclineRows = () =>
	fs
		.readFileSync(path.join(dir, DECLINES_REL), "utf8")
		.split("\n")
		.filter(Boolean)
		.map((l) => JSON.parse(l));

const ask = (q: number, ...declined: string[]) =>
	`❓ **Q${q}** — May page ${q} go live?\n\n**Declined:** \`site/suspects.html\`${
		declined.length > 0
			? `\n${declined.map((d) => `- ${d}: too dear`).join("\n")}`
			: " — none"
	}\n`;

const buildAsking = (text: string) => ({
	type: "assistant",
	message: { content: [{ type: "text", text }] },
});
const buildTyped = (content: string) => ({
	type: "user",
	origin: { kind: "human" },
	message: { content },
});
const chat = (...rows: object[]) => {
	const file = seatTranscriptPath(path.join(stubs, "config"), dir, "s1");
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
};

const accept = (ids: string, source = "acme/widgets#12 Q3") =>
	run([...RULING.slice(0, -1), source, "--accepts", ids, "--question", "3"]);

const expectNothingWritten = (rows: object[]) => {
	expect(fs.existsSync(path.join(dir, ".claude/rulings/register.jsonl"))).toBe(
		false,
	);
	expect(readDeclineRows()).toEqual(rows);
};

describe("--accepts on an approval (#8394)", () => {
	it("writes the ids on the entry and fills each row's accepted-by, in one commit", () => {
		const other = buildRow("D9-1");
		seedDeclines(buildRow("D12-1"), other, buildRow("D12-2"));
		chat(
			buildAsking(ask(3, "D12-1", "D12-2")),
			buildTyped("accept all, Q3 too"),
		);
		const r = accept("D12-1,D12-2");
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(readEntries()).toEqual([
			expect.objectContaining({ id: "R12-1", accepts: ["D12-1", "D12-2"] }),
		]);
		const by = expect.stringMatching(/^R12-1, \d{4}-\d{2}-\d{2}$/);
		expect(readDeclineRows()).toEqual([
			{ ...buildRow("D12-1"), acceptedBy: by },
			other,
			{ ...buildRow("D12-2"), acceptedBy: by },
		]);
		expect(readLastCommit()).toContain(DECLINES_REL);
	});

	it.each([
		["an unknown id", "D12-7", "", "D12-7 is not a row of"],
		[
			"a row already accepted",
			"D12-1",
			"R5-1, 2026-12-20",
			"D12-1 is accepted already, by R5-1, 2026-12-20",
		],
	])("refuses %s, writing nothing", (_name, ids, acceptedBy, said) => {
		const row = buildRow("D12-1", acceptedBy);
		seedDeclines(row);
		chat(buildAsking(ask(3, "D12-1")), buildTyped("Q3 yes"));
		const r = accept(ids);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(said);
		expectNothingWritten([row]);
	});

	it("takes none for an approval whose block said none, on a bulk yes", () => {
		chat(buildAsking(ask(3)), buildTyped("accept all"));
		const r = accept("none");
		expect(r.stderr).toBe("");
		expect(readEntries()).toEqual([expect.objectContaining({ accepts: [] })]);
	});

	it("refuses --accepts on his own words", () => {
		const r = run([
			"--statement",
			"s",
			"--words",
			"founder-words",
			"--source",
			"acme/widgets#12",
			"--accepts",
			"none",
		]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			"--accepts goes only with --words accepted-option",
		);
	});
});

describe("a bulk yes over declined findings (R8384-1)", () => {
	const Unnamed = "names Q3";

	it("refuses the row ids, writing nothing", () => {
		const row = buildRow("D12-1");
		seedDeclines(row);
		chat(buildAsking(ask(3, "D12-1")), buildTyped("accept all"));
		const r = accept("D12-1");
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(Unnamed);
		expect(r.stderr).toContain("R8384-1");
		expectNothingWritten([row]);
	});

	describe("on a round answered on GitHub", () => {
		const Link = "https://github.com/acme/gadgets/issues/7#issuecomment-51";
		const thread = (...bodies: string[]) =>
			fs.writeFileSync(
				path.join(stubs, "comments.json"),
				JSON.stringify(
					bodies.map((body, i) => ({
						id: 51 + i,
						body,
						html_url: `https://github.com/acme/gadgets/issues/7#issuecomment-${51 + i}`,
						created_at: "2026-12-21T10:00:00Z",
					})),
				),
			);
		const linked = () => accept("D12-1", `acme/gadgets#7 Q3 (A), ${Link}`);

		it("takes a later comment naming the question", () => {
			seedDeclines(buildRow("D12-1"));
			thread(ask(3, "D12-1"), "accept all", "Q3 yes");
			const r = linked();
			expect(r.stderr).toBe("");
			expect(r.status).toBe(0);
		});

		it("refuses a bulk yes there, whatever another round's Q3 in chat was told", () => {
			const row = buildRow("D12-1");
			seedDeclines(row);
			thread(ask(3, "D12-1"), "accept all");
			chat(buildAsking("❓ **Q3** — Another matter?"), buildTyped("Q3 yes"));
			const r = linked();
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(Unnamed);
			expectNothingWritten([row]);
		});
	});
});
