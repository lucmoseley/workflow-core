// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	buildHandOffComment,
	handOffFaults,
	handOffIn,
	parseHandOff,
	readThread,
} from "./hand-off.js";

const leading = (bodies: string[]) => {
	const thread = bodies.map((body, i) => ({
		body,
		createdAt: String(i).padStart(4, "0"),
	}));
	return handOffIn(thread, thread[0] as (typeof thread)[number]);
};

const DIFF = [
	"diff --git a/scripts/x.js b/scripts/x.js",
	"--- a/scripts/x.js",
	"+++ b/scripts/x.js",
	"@@ -1 +1 @@",
	"-old",
	"+new",
	"",
].join("\n");

const comments = (over = {}) =>
	buildHandOffComment({
		head: "**Refill loop:** stopped job1.",
		narration: "USER: /implement 7\nA: Reading the ticket.",
		base: "abc1234",
		done: "none",
		left: "continue /implement 7 from the narration",
		blockedOn: "nothing",
		files: ["scripts/x.js"],
		diff: DIFF,
		...over,
	});
const comment = (over = {}) => {
	const [body, ...rest] = comments(over);
	expect(rest).toEqual([]);
	return body ?? "";
};

describe("buildHandOffComment (#2659)", () => {
	it("ends in a block read-hand-off reads as well formed, with its diff", () => {
		const body = comment();
		expect(handOffFaults(body)).toEqual([]);
		expect(parseHandOff(body)).toMatchObject({
			uncommitted: ["scripts/x.js"],
			diff: DIFF,
			fields: { Base: "abc1234", Done: "none" },
		});
		expect(body).toMatch(/^\*\*Refill loop:\*\* stopped job1\.\n\n<details>/);
		expect(body).toContain("A: Reading the ticket.");
	});

	it("opens a diff on a tilde fence with a padded info string, and on no other fence (#7575)", () => {
		const body = [
			"**Hand-off:**",
			"- Base: abc1234",
			"```js",
			"-not a diff",
			"```",
			"~~~~  diff ",
			DIFF,
			"~~~~",
		].join("\n");
		expect(parseHandOff(body)?.diff).toBe(`${DIFF}\n`);
	});

	it("reads a diff past a context line that is a fence", () => {
		const diff = DIFF.replace("-old", " ```\n-old");
		expect(parseHandOff(comment({ diff }))).toMatchObject({ diff });
	});

	it("writes `Uncommitted: none` and no diff where no file is uncommitted", () => {
		const body = comment({ files: [], diff: "" });
		expect(handOffFaults(body)).toEqual([]);
		expect(parseHandOff(body)).toMatchObject({ uncommitted: [], diff: null });
	});

	it("keeps the newest narration lines that fit under the limit", () => {
		const narration = Array.from(
			{ length: 8000 },
			(_, i) => `A: line ${i}`,
		).join("\n");
		const body = comment({ narration });
		expect(body.length).toBeLessThanOrEqual(65_536);
		expect(body).toContain("A: line 7999");
		expect(body).not.toContain("A: line 0\n");
		expect(handOffFaults(body)).toEqual([]);
	});

	it("fences a narration that quotes a fence past its own", () => {
		const body = comment({ narration: "A: ran ```diff\nA: and ````x````" });
		expect(body).toContain("`````text");
		expect(handOffFaults(body)).toEqual([]);
	});

	it("reads a part label or header inside the diff as diff", () => {
		const diff = DIFF.replace(
			"+new\n",
			"+new\n **Hand-off diff, part 2/3:**\n **Hand-off:**\n",
		);
		const body = comment({ diff });
		expect(handOffFaults(body)).toEqual([]);
		expect(parseHandOff(body)?.diff).toBe(diff);
	});

	it("keeps a diff whose last line is a blank context line", () => {
		const diff = DIFF.replace("+new\n", "+new\n \n");
		expect(parseHandOff(comment({ diff }))?.diff).toBe(diff);
	});
});

describe("readThread (#8354)", () => {
	const thread = (bodies: string[]) =>
		bodies.map((body, i) => ({ body, createdAt: `2026-12-2${String(i)}` }));

	it("names a malformed newest hand-off beside the newest well-formed one", () => {
		const good = comment();
		const bad = comment({ base: "not-a-sha" });
		const { newest, wellFormed } = readThread(thread([good, "Noted.", bad]));
		expect(newest?.comment.body).toBe(bad);
		expect(newest?.faults).toEqual([
			"its `Base:` is `not-a-sha`, not a commit sha",
		]);
		expect(wellFormed?.comment.body).toBe(good);
	});

	it("finds no hand-off in a thread that carries none", () => {
		expect(readThread(thread(["Reading it."]))).toEqual({
			newest: null,
			wellFormed: null,
		});
	});

	it("checks the round's question against Blocked on", () => {
		const { newest, wellFormed } = readThread(
			thread([comment({ blockedOn: "Q2" })]),
			"3",
		);
		expect(newest?.faults).toEqual([
			"its `Blocked on:` does not name the round's Q3",
		]);
		expect(wellFormed).toBeNull();
	});
});

describe("buildHandOffComment past the comment limit (#8336)", () => {
	const section = (f: string, lines: number) =>
		[
			`diff --git a/${f} b/${f}`,
			`--- a/${f}`,
			`+++ b/${f}`,
			`@@ -1,${lines} +1,${lines} @@`,
			...Array.from({ length: lines }, (_, i) => `-old ${i}\n+new ${i}`),
			"",
		].join("\n");
	const files = ["a.js", "b.js", "c.js", "d.js"];
	const bigDiff = files.map((f) => section(f, 2500)).join("");
	const split = (over = {}) => comments({ files, diff: bigDiff, ...over });

	it("posts the hand-off and numbered continuation comments, each under the limit, that rejoin to the diff", () => {
		const posted = split();
		expect(bigDiff.length).toBeGreaterThan(150_000);
		expect(posted.length).toBeGreaterThan(2);
		for (const b of posted) expect(b.length).toBeLessThanOrEqual(65_536);
		const [first = "", ...rest] = posted;
		expect(first).toContain(`**Hand-off diff, part 1/${posted.length}:**`);
		expect(rest.map((b) => b.split("\n", 1)[0])).toEqual(
			rest.map((_, i) => `**Hand-off diff, part ${i + 2}/${posted.length}:**`),
		);
		expect(leading([first, ...rest]).faults).toEqual([]);
		expect(leading([first, ...rest]).handOff?.diff).toBe(bigDiff);
		for (const b of rest) expect(parseHandOff(b)).toBeNull();
	});

	it("names a missing part, and reads no part past a newer hand-off", () => {
		const [first = "", second = "", ...rest] = split();
		expect(leading([first, ...rest]).faults).toContain(
			`its diff part 2/${rest.length + 2} is missing: no comment after it opens \`**Hand-off diff, part 2/${rest.length + 2}:**\``,
		);
		expect(leading([first, comment(), second, ...rest]).faults).toEqual(
			expect.arrayContaining([expect.stringContaining("part 2/")]),
		);
	});

	it("names a part posted twice, and one outside its count", () => {
		const posted = split();
		const [first = "", second = "", ...rest] = posted;
		expect(leading([first, second, second, ...rest]).faults).toContain(
			`its diff part 2/${posted.length} is posted more than once`,
		);
		const stray = second.replace(/part 2\/\d+/, "part 2/9");
		expect(leading([first, second, stray, ...rest]).faults.join()).toContain(
			"carries diff part 2/9, outside its",
		);
	});

	it("reads the parts by when they were posted, whatever order the thread arrives in", () => {
		const posted = split();
		const thread = posted.map((body, i) => ({
			body,
			createdAt: String(i).padStart(4, "0"),
		}));
		const { wellFormed } = readThread([...thread].reverse());
		expect(wellFormed?.comment).toBe(thread[0]);
		expect(wellFormed?.handOff?.diff).toBe(bigDiff);
	});

	it("takes a newer hand-off posted among the parts as the thread's, cutting the parts off", () => {
		const [first = "", second = "", ...rest] = split();
		const newer = comment();
		const { newest, wellFormed } = readThread(
			[first, newer, second, ...rest].map((body, i) => ({
				body,
				createdAt: String(i).padStart(4, "0"),
			})),
		);
		expect(newest?.comment.body).toBe(newer);
		expect(wellFormed).toBe(newest);
	});

	it("passes comments between the parts that carry none", () => {
		const [first = "", ...rest] = split();
		expect(leading([first, "Reading it.", ...rest]).faults).toEqual([]);
	});

	it("splits a file too long for one comment at its hunks", () => {
		const hunks = Array.from(
			{ length: 400 },
			(_, h) =>
				`@@ -${h * 10 + 1},3 +${h * 10 + 1},3 @@\n ctx\n-old ${"o".repeat(150)}\n+new ${"n".repeat(150)}\n`,
		).join("");
		const diff = `diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n${hunks}`;
		const posted = comments({ files: ["a.js"], diff });
		expect(posted.length).toBeGreaterThan(1);
		for (const b of posted.slice(1)) expect(b).toMatch(/```diff\n@@ /);
		expect(leading([posted[0] ?? "", ...posted.slice(1)]).handOff?.diff).toBe(
			diff,
		);
	});

	it("throws on a diff line longer than a comment holds", () => {
		const diff = `diff --git a/a.js b/a.js\n@@ -1 +1 @@\n+${"x".repeat(70_000)}\n`;
		expect(() => comments({ files: ["a.js"], diff })).toThrow(
			"runs past a comment's limit",
		);
	});
});
