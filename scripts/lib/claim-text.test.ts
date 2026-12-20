// @vitest-environment node

import { describe, expect, it } from "vitest";
import { buildClaimText, type ClaimRead } from "./claim-text.mts";
import type { IssueComment } from "./issue-comments.mts";
import type { Issue } from "./tracker-ops.js";

const buildIssue = (over: Partial<Issue> = {}): Issue => ({
	number: 530,
	title: "Claim a ticket",
	state: "open",
	labels: [],
	repo: "acme/widgets",
	body: "Ticket body.",
	parentPath: null,
	isPullRequest: false,
	createdAt: "2026-12-01T10:00:00Z",
	...over,
});

const buildComment = (id: number, body: string): IssueComment => ({
	id,
	login: "ann",
	body,
	html_url: `https://github.com/acme/widgets/issues/530#issuecomment-${id}`,
	created_at: "2026-12-02T10:00:00Z",
});

const buildRead = (over: Partial<ClaimRead> = {}): ClaimRead => ({
	issue: buildIssue(),
	parent: buildIssue({ number: 528, title: "Spec", body: "Parent body." }),
	comments: [],
	...over,
});

const ROOM = 4000;
const PARENT_CUT = "more characters: `gh issue view 528 --repo acme/widgets`";
const ALL_COMMENTS = "`gh issue view 530 --repo acme/widgets --json comments`";
const commentCut = (id: number) =>
	`more characters: \`gh api repos/acme/widgets/issues/comments/${id} --jq .body\``;

describe("a claim that fits", () => {
	it("prints no comment section for a ticket with none", () => {
		expect(buildClaimText(buildRead(), ROOM)).toBe(
			"#530 Claim a ticket\nstate: open\nlabels: (none)\n\nTicket body.\n\nParent #528 Spec\nlabels: (none)\n\nParent body.\n",
		);
	});

	it("prints each comment's author, date, URL and body, oldest first, between the body and the parent", () => {
		const url = "https://github.com/acme/widgets/issues/530#issuecomment-";
		const comments = [buildComment(1, "First."), buildComment(2, "Second.")];
		expect(buildClaimText(buildRead({ comments }), ROOM)).toBe(
			`#530 Claim a ticket\nstate: open\nlabels: (none)\n\nTicket body.\n\nComment by ann, 2026-12-02T10:00:00Z — ${url}1\n\nFirst.\n\nComment by ann, 2026-12-02T10:00:00Z — ${url}2\n\nSecond.\n\nParent #528 Spec\nlabels: (none)\n\nParent body.\n`,
		);
	});

	it("prints everything whole at exactly its own length", () => {
		const read = buildRead({
			comments: [1, 2, 3].map((id) => buildComment(id, `${id}`.repeat(500))),
		});
		const whole = buildClaimText(read, 100_000);
		expect(buildClaimText(read, whole.length)).toBe(whole);
		expect(whole).not.toContain("more characters");
	});

	it("leaves out a parent that could not be read, and claims no standing for it", () => {
		const text = buildClaimText(buildRead({ parent: "unread" }), ROOM);
		expect(text).not.toContain("arent");
	});
});

describe("a claim over its room", () => {
	it("cuts the parent's body before any comment, naming the command for the rest", () => {
		const old = "o".repeat(1000);
		const text = buildClaimText(
			buildRead({
				parent: buildIssue({ number: 528, body: "p".repeat(9000) }),
				comments: [buildComment(1, old), buildComment(2, "Newest.")],
			}),
			ROOM,
		);
		expect(text.length).toBeLessThanOrEqual(ROOM);
		expect(text).toContain(PARENT_CUT);
		expect(text).toContain(old);
		expect(text).not.toContain("not printed");
	});

	it("then cuts the oldest comments, keeping the newer ones and the newest whole", () => {
		const [a, b, c, d] = ["a", "b", "c", "d"].map((x) => x.repeat(1200));
		const text = buildClaimText(
			buildRead({
				parent: buildIssue({ number: 528, body: "p".repeat(9000) }),
				comments: [a, b, c, d].map((body, i) =>
					buildComment(i + 1, String(body)),
				),
			}),
			ROOM,
		);
		expect(text.length).toBeLessThanOrEqual(ROOM);
		expect(text).toContain("Ticket body.");
		expect(text).toContain(String(c));
		expect(text).toContain(String(d));
		expect(text).toContain(commentCut(2));
		expect(text).toContain(`1 older comment(s) not printed: ${ALL_COMMENTS}`);
		expect(text).toContain(PARENT_CUT);
	});

	it("cuts the newest comment, then the ticket's body, only where they alone do not fit", () => {
		const body = "b".repeat(3000);
		const comments = [buildComment(1, "n".repeat(3000))];
		const newestCut = buildClaimText(
			buildRead({ issue: buildIssue({ body }), comments }),
			ROOM,
		);
		expect(newestCut).toContain(body);
		expect(newestCut).toContain(commentCut(1));

		const bothCut = buildClaimText(
			buildRead({ issue: buildIssue({ body: body.repeat(2) }), comments }),
			ROOM,
		);
		expect(bothCut.length).toBeLessThanOrEqual(ROOM);
		expect(bothCut).toContain(
			"more characters: `gh issue view 530 --repo acme/widgets`",
		);
	});

	it("stays inside every room a claim can have, never splitting a character", () => {
		const read = buildRead({
			issue: buildIssue({ body: "b".repeat(700) }),
			parent: buildIssue({ number: 528, body: "😀".repeat(2000) }),
			comments: Array.from({ length: 12 }, (_, i) =>
				buildComment(i + 1, "😀".repeat(40 * (i + 1))),
			),
		});
		for (let room = 1500; room < 12_000; room += 7) {
			const text = buildClaimText(read, room);
			expect(text.length).toBeLessThanOrEqual(room);
			expect(text.isWellFormed()).toBe(true);
		}
	});
});
