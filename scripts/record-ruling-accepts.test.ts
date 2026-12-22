// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildAsk,
	buildSaid,
	buildTyped,
} from "./lib/approval-accepts-testkit.ts";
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

const buildRow = (id: string) => ({
	id,
	ticket: Number(id.slice(1).split("-")[0]),
	paths: ["site/suspects.html"],
	route: "code-review",
	finding: `finding ${id}`,
	disposition: "declined",
	reason: "costs more than it saves",
	acceptedBy: "",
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
			buildSaid(buildAsk(3, "D12-1: a", "D12-2: b")),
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

	it("refuses an unknown id, writing nothing", () => {
		const row = buildRow("D12-1");
		seedDeclines(row);
		chat(buildSaid(buildAsk(3, "D12-7: a")), buildTyped("Q3 yes"));
		const r = accept("D12-7");
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("D12-7 is not a row of");
		expectNothingWritten([row]);
	});

	it("takes none for an approval whose block said none, on a bulk yes", () => {
		chat(buildSaid(buildAsk(3)), buildTyped("accept all"));
		const r = accept("none");
		expect(r.stderr).toBe("");
		expect(readEntries()).toEqual([expect.objectContaining({ accepts: [] })]);
	});

	it("refuses none, saying the transcript was not read, where it cannot be", () => {
		const file = seatTranscriptPath(path.join(stubs, "config"), dir, "s1");
		fs.mkdirSync(file, { recursive: true });
		const r = accept("none");
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("this session's transcript was not read");
		expect(r.stderr).toContain("Q3's asking was not found");
	});

	it("refuses none, saying the linked round was not read, where it cannot be", () => {
		const r = accept(
			"none",
			"https://github.com/elsewhere/x/issues/7#issuecomment-51",
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("the linked round was not read");
		expect(r.stderr).toContain("Q3's asking was not found");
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

describe("a plain yes over declined findings (R8420-1)", () => {
	const Unanswered = "has not replied since Q3";

	it("refuses an entry that leaves --accepts off, writing nothing", () => {
		const row = buildRow("D12-1");
		seedDeclines(row);
		chat(buildSaid(buildAsk(3, "D12-1: a")), buildTyped("accept all"));
		const r = run([...RULING, "--question", "3"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("takes --accepts");
		expectNothingWritten([row]);
	});

	it("refuses the row ids before he has replied, writing nothing", () => {
		const row = buildRow("D12-1");
		seedDeclines(row);
		chat(buildSaid(buildAsk(3, "D12-1: a")));
		const r = accept("D12-1");
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(Unanswered);
		expectNothingWritten([row]);
	});

	it("takes a plain yes over two questions, printing each finding accepted", () => {
		const row = buildRow("D12-1");
		seedDeclines(row);
		chat(
			buildSaid(`${buildAsk(2)}\n${buildAsk(3, "D12-1: a")}`),
			buildTyped("Looks good, go ahead and launch"),
		);
		const r = accept("D12-1");
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(`D12-1: ${row.finding}`);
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

		it("takes a later comment", () => {
			seedDeclines(buildRow("D12-1"));
			thread(`${buildAsk(2)}\n${buildAsk(3, "D12-1: a")}`, "all good");
			const r = linked();
			expect(r.stderr).toBe("");
			expect(r.status).toBe(0);
		});

		it("refuses a round with no reply, whatever another round's Q3 in chat was told", () => {
			const row = buildRow("D12-1");
			seedDeclines(row);
			thread(`${buildAsk(2)}\n${buildAsk(3, "D12-1: a")}`);
			chat(buildSaid("❓ **Q3** — Another matter?"), buildTyped("Q3 yes"));
			const r = linked();
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(Unanswered);
			expectNothingWritten([row]);
		});
	});
});
