// @vitest-environment node

import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { buildDropAcceptance, buildDropEvidence } from "./drop-evidence.js";
import { dropTicketFiler } from "./fix-ticket.js";
import { parseGateRefusal } from "./lander-git.js";
import type { Drop } from "./queue-lander.js";
import { buildSimilarRefusal } from "./similar-titles.js";

const require = createRequire(__filename);
// #5529
const {
	FilingRefusedError,
}: typeof import("./filing-refused.js") = require("./filing-refused.js");

const flag = (args: string[], name: string) => args[args.indexOf(name) + 1];

const A = "a".repeat(40);
const M = "f".repeat(40);
const DROP: Drop = {
	name: "wt-1",
	sha: A,
	ref: "dropped/wt-1",
	onto: M,
	cause: { kind: "conflict", name: "wt-1", files: ["x.js", "y.js"] },
	ticket: null,
	at: 0,
	state: "open",
	decidedAt: 0,
};
const HELD = [{ ref: DROP.ref, sha: A }];
const OWN_BODY = `## Acceptance criteria\n\n- [ ] ${buildDropAcceptance(DROP)}\n- [ ] Added by hand.\n`;

describe("dropTicketFiler", () => {
	function dropFiler(
		subjects: string[],
		states: Record<number, "open" | "closed"> = {},
		listed: { number: number; title: string; body?: string }[] = [],
		{
			units = {} as Record<string, number[]>,
			status = 0,
			refuseParent = null as string | null,
			stderr = "file-issue: rule:x refused it\n",
			advisory = "",
			had = [] as { n: number; text: string }[],
			similar = [] as number[],
			linkRefused = null as string | null,
			commentFault = null as string | null,
			blocked = {} as Record<number, number[]>,
			blockers = {} as Record<number, number[]>,
		} = {},
	) {
		const files: { args: string[]; input: string }[] = [];
		const ranges: string[] = [];
		const reopened: number[] = [];
		const bodies: { n: number; body: string }[] = [];
		const comments: { n: number; text: string }[] = [];
		const closes: { n: number; comment: string }[] = [];
		const reopens: { n: number; comment: string }[] = [];
		const links: [number, number][] = [];
		const tracker = dropTicketFiler({
			subjectsOf: (base, tip) => {
				ranges.push(`${base}..${tip}`);
				return subjects;
			},
			openUnits: (parent) => units[String(parent)] ?? [],
			openTitled: (prefix) =>
				listed
					.filter((c) => c.title.startsWith(prefix))
					.map((c) => ({ body: "", ...c })),
			refresh: (n, body) => {
				bodies.push({ n, body });
			},
			comment: (n, text) => {
				if (commentFault !== null) throw new Error(commentFault);
				comments.push({ n, text });
			},
			hasComment: (n, text) =>
				[...had, ...comments].some((c) => c.n === n && c.text.includes(text)),
			close: (n, comment) => {
				closes.push({ n, comment });
			},
			fileIssue: (args, input) => {
				files.push({ args, input });
				if (similar.length > 0 && !args.includes("--distinct-from"))
					return {
						status: 2,
						stdout: "",
						stderr: `file-issue: Open issues whose titles resemble this one — a duplicate, or its natural parent?\n${buildSimilarRefusal(similar, similar)}\n`,
					};
				if (refuseParent !== null && args.includes("--parent"))
					return {
						status: 2,
						stdout: "",
						stderr: `${advisory}file-issue: ${refuseParent}\n`,
					};
				return status === 0
					? { status, stdout: "Filed #9: https://x/9\n", stderr: "" }
					: { status, stdout: "", stderr: `${advisory}${stderr}` };
			},
			bodyOf: () => OWN_BODY,
			stateOf: (n) => {
				const state = states[n];
				if (!state) throw new Error(`no issue #${n}`);
				return state;
			},
			reopen: (n, comment) => {
				reopened.push(n);
				reopens.push({ n, comment });
			},
			linkBlocker: (a, b) => {
				links.push([a, b]);
				return linkRefused;
			},
			readOpenBlocked: (n) => blocked[n] ?? [],
			readOpenBlockers: (n) => blockers[n] ?? [],
		});
		return {
			filed: (d: Partial<Drop> = {}, held = HELD) =>
				tracker.fileDropTicket({ ...DROP, ...d }, held),
			said: (d: Partial<Drop> = {}) =>
				tracker.fileDropTicket({ ...DROP, ...d }, HELD).line,
			found: () => tracker.findDropTicket(DROP.name),
			close: (
				n: number,
				by: { ref: string; sha: string; how: string } = {
					ref: "main",
					sha: M,
					how: "the dropped tip is in its history",
				},
			) => tracker.closeDropTicket(n, DROP, by),
			closeCited: (
				n: number | null,
				claimed: number[] = [],
				landed: { ref: string; sha: string; how: string } | null = {
					ref: "main",
					sha: M,
					how: "x",
				},
				drop: Drop = DROP,
			) => {
				const lines: string[] = [];
				tracker.closeCitedTickets(n, drop, landed, {
					isClaimed: (k) => claimed.includes(k),
					say: (l) => lines.push(l),
				});
				return lines;
			},
			links,
			files,
			ranges,
			reopened,
			refresh: (
				n: number,
				d: Partial<Drop>,
				held: { ref: string; sha: string }[],
			) => tracker.refreshDropTicket(n, { ...DROP, ...d }, held),
			reopen: (n: number, left: { ref: string; sha: string; how: string }) =>
				tracker.reopenDropTicket(n, DROP, left),
			bodies,
			comments,
			closes,
			reopens,
		};
	}

	it("finds the lowest-numbered open ticket whose title starts with the branch's prefix, whatever sha it was filed at, and none where only a near name does", () => {
		const buildTitled = (number: number, title: string) => ({ number, title });
		const near = [
			buildTitled(5, "Fix queue/wt-10, dropped by the queue lander: x"),
			buildTitled(6, "Fix queue/wt-1-b, dropped by the queue lander: x"),
		];

		expect(dropFiler([], {}, near).found()).toBeNull();
		expect(
			dropFiler([], {}, [
				...near,
				buildTitled(8, "Fix queue/wt-1, dropped by the queue lander: y"),
				buildTitled(7, "Fix queue/wt-1, dropped by the queue lander: x"),
			]).found(),
		).toBe(7);
	});

	it("updates the branch's open ticket in place on a further drop: its body replaced, one comment naming the new sha and cause, nothing filed or reopened", () => {
		const B = "b".repeat(40);
		const f = dropFiler(["Add the widget (#12)"], { 12: "closed" }, [
			{
				number: 5,
				title: "Fix queue/wt-1, dropped by the queue lander: Start",
				body: `dropped \`queue/wt-1\` at ${A}`,
			},
		]);

		const out = f.filed({ sha: B, ref: "dropped/wt-1-bbbbbbbbb" }, [
			{ ref: "dropped/wt-1-bbbbbbbbb", sha: B },
			{ ref: "dropped/wt-1", sha: A },
		]);

		expect(out).toEqual({
			number: 5,
			line: "fix ticket updated: #5 now names queue/wt-1 at bbbbbbbbb",
		});
		expect(f.files).toEqual([]);
		expect(f.reopened).toEqual([]);
		expect(f.bodies).toHaveLength(1);
		const [{ n, body }] = f.bodies;
		expect(n).toBe(5);
		expect(body).toContain(`\`queue/wt-1\` at ${B}`);
		expect(body).toContain(`onto \`main\` at ${M}`);
		expect(body).toContain("- `x.js`\n- `y.js`");
		expect(body).toContain(`- \`dropped/wt-1-bbbbbbbbb\` at ${B}, this drop`);
		expect(body).toContain(`- \`dropped/wt-1\` at ${A}\n`);
		expect(body).toContain("- [ ] bbbbbbbbb's change merges onto `main`");
		expect(f.comments).toEqual([
			{
				n: 5,
				text: `The queue lander dropped \`queue/wt-1\` again, at ${B}: it conflicts with \`main\`. This ticket's body now describes that drop.`,
			},
		]);
	});

	it("adds no second comment where an update cut short left its comment and the old body, and replaces the body", () => {
		const B = "b".repeat(40);
		const f = dropFiler(
			["Start"],
			{},
			[
				{
					number: 5,
					title: "Fix queue/wt-1, dropped by the queue lander: Start",
					body: `dropped \`queue/wt-1\` at ${A}`,
				},
			],
			{ had: [{ n: 5, text: `dropped again, at ${B}` }] },
		);

		f.filed({ sha: B });

		expect(f.comments).toEqual([]);
		expect(f.bodies.map((b) => b.n)).toEqual([5]);
		expect(f.bodies[0].body).toContain(`\`queue/wt-1\` at ${B}`);
	});

	it("refreshes a ticket's body to the drop and dropped refs its branch still holds, with no comment", () => {
		const B = "b".repeat(40);
		const f = dropFiler(["Start"]);

		f.refresh(5, { sha: B }, [{ ref: "dropped/wt-1-bbbbbbbbb", sha: B }]);

		expect(f.comments).toEqual([]);
		expect(f.bodies.map((b) => b.n)).toEqual([5]);
		expect(f.bodies[0].body).toContain(
			`- \`dropped/wt-1-bbbbbbbbb\` at ${B}, this drop`,
		);
		expect(f.bodies[0].body).not.toContain("`dropped/wt-1` at");
	});

	it("throws, refreshing nothing, where the drop has no commit off main", () => {
		const f = dropFiler([]);

		expect(() => f.refresh(5, {}, [])).toThrow(
			"queue/wt-1 at aaaaaaaaa has no commit off fffffffff",
		);
		expect(f.bodies).toEqual([]);
	});

	it("leaves an open ticket whose body already names the drop's sha as it is, naming it", () => {
		const f = dropFiler(["Tidy"], {}, [
			{
				number: 5,
				title: "Fix queue/wt-1, dropped by the queue lander: Tidy",
				body: `dropped \`queue/wt-1\` at ${A}`,
			},
		]);

		expect(f.filed()).toEqual({
			number: 5,
			line: "fix ticket already open: #5",
		});
		expect(f.files).toEqual([]);
		expect(f.bodies).toEqual([]);
		expect(f.comments).toEqual([]);
	});

	it("closes an open ticket with a comment naming the main sha that holds the work and how, and leaves a closed one alone", () => {
		const f = dropFiler([], { 5: "open", 6: "closed" });

		f.close(5);
		f.close(6);

		expect(f.closes).toEqual([
			{
				n: 5,
				comment: `Closed by the queue lander: \`main\` at ${M} holds the work of \`queue/wt-1\` dropped at ${A}: the dropped tip is in its history.`,
			},
		]);
		expect(f.bodies).toEqual([
			{
				n: 5,
				body: OWN_BODY.replace(
					`- [ ] ${buildDropAcceptance(DROP)}`,
					`- [x] ${buildDropAcceptance(DROP)}`,
				),
			},
		]);
	});

	it("closes a ticket whose work a live queue ref carries with a comment naming that ref, its sha and how, and that it is not on main yet (#7117)", () => {
		const f = dropFiler([], { 5: "open" });
		const Q = "e".repeat(40);
		const R = "f".repeat(40);

		f.close(5, {
			ref: "queue/implement-9-new",
			sha: Q,
			how: `a Relands line in ${R} names the dropped tip`,
		});

		expect(f.closes).toEqual([
			{
				n: 5,
				comment: `Closed by the queue lander: \`queue/implement-9-new\` at ${Q} holds the work of \`queue/wt-1\` dropped at ${A}: a Relands line in ${R} names the dropped tip. That ref is not on \`main\` yet, so \`dropped/wt-1\` stays until \`main\` holds the work.`,
			},
		]);
	});

	it("reopens a ticket with a comment naming the ref that left unlanded and the dropped ref still holding the work (#7260)", () => {
		const f = dropFiler([], { 5: "closed" });
		const Q = "e".repeat(40);

		f.reopen(5, { ref: "queue/implement-9-new", sha: Q, how: "x" });

		expect(f.reopens).toEqual([
			{
				n: 5,
				comment: `Reopened by the queue lander: \`queue/implement-9-new\` at ${Q}, which held the work of \`queue/wt-1\` dropped at ${A}, left without reaching \`main\`. \`dropped/wt-1\` still holds that work.`,
			},
		]);
	});

	it("names the thrown error's message line, not the loader's file path, where file-issue.js would not load", () => {
		const f = dropFiler(["Tidy"], {}, [], {
			status: 1,
			stderr:
				"node:internal/modules/cjs/loader:1520\n  throw err;\n  ^\n\nError: Cannot find module './lib/x.js'\nRequire stack:\n- /r/scripts/file-issue.js\n",
		});

		expect(() => f.said()).toThrow(
			"fix ticket for a commit on queue/wt-1 not filed: Error: Cannot find module './lib/x.js'",
		);
	});

	it("files an unrecorded drop's ticket saying why is unknown and naming the fixer's own queue ref as its route (#7764)", () => {
		const f = dropFiler(["Add the widget"]);

		f.said({ cause: { kind: "unrecorded", name: "wt-1" } });

		expect(f.files[0].input).toContain(
			`why is unknown, as the lander's drop record lost its entry; its commits are read off \`main\` at ${M}`,
		);
		expect(f.files[0].input).toContain(
			`aaaaaaaaa's change merges onto \`main\`, passes the whole suite there, and is pushed to the fixing session's own queue ref, descending from aaaaaaaaa or carrying a \`Relands: ${A}\` line.`,
		);
	});

	const ReopenNote = `Reopened by the queue lander: queue/wt-1 at ${A}, which cites it, was dropped and its owning session was not read as working.`;
	const Refused = "#12 is takes:implement, worked on itself";
	const ReopenWhy = ` Why it was dropped: ${buildDropEvidence(DROP)}`;
	const ReopenComment = `${ReopenNote}${ReopenWhy}`;

	it("reopens a closed cited ticket with a note saying why the work was dropped before filing under it, then notes that the fix ticket is its sub-issue", () => {
		const f = dropFiler(["Add the widget (#12)"], { 12: "closed" });

		f.said();

		expect(f.reopens).toEqual([{ n: 12, comment: ReopenComment }]);
		expect(f.reopens[0]?.comment).toContain("`x.js`");
		expect(flag(f.files[0].args, "--parent")).toBe("12");
		expect(f.links).toEqual([]);
		expect(f.comments).toEqual([
			{ n: 12, text: "Its fix ticket #9 is its sub-issue." },
		]);
	});

	it("blocks a reopened cited ticket file-issue refuses a child of on its standalone fix ticket, naming the edge and the refusal (#7353)", () => {
		const f = dropFiler(["Add the widget (#12)"], { 12: "closed" }, [], {
			refuseParent: Refused,
		});

		expect(f.said()).toBe("Filed #9: https://x/9");

		expect(f.reopens).toEqual([{ n: 12, comment: ReopenComment }]);
		expect(f.links).toEqual([[12, 9]]);
		expect(f.comments).toEqual([
			{
				n: 12,
				text: `Its fix ticket #9 blocks it, filed standalone as file-issue refused it under #12, which a commit on queue/wt-1 cites: file-issue: ${Refused}. The lander closes #12 again once #9 is closed and its dropped ref is reaped.`,
			},
		]);
	});

	it("blocks an open cited ticket a failed filing of an earlier run reopened, and leaves one it never reopened unblocked (#7353)", () => {
		const earlier = dropFiler(["Add the widget (#12)"], { 12: "open" }, [], {
			refuseParent: Refused,
			had: [{ n: 12, text: ReopenNote }],
		});
		const never = dropFiler(["Add the widget (#12)"], { 12: "open" }, [], {
			refuseParent: Refused,
		});

		earlier.said();
		never.said();

		expect(earlier.reopens).toEqual([]);
		expect(earlier.links).toEqual([[12, 9]]);
		expect(earlier.comments.map((c) => c.n)).toEqual([12]);
		expect(never.links).toEqual([]);
		expect(never.comments).toEqual([]);
	});

	it("names an unmade blocking edge in its line and its note, which then claims no re-close (#7353)", () => {
		const f = dropFiler(["Add the widget (#12)"], { 12: "closed" }, [], {
			refuseParent: Refused,
			linkRefused: "POST failed: HTTP 502",
		});

		expect(f.said()).toBe(
			"Filed #9: https://x/9; #12 not blocked on it: POST failed: HTTP 502",
		);
		expect(f.comments.map((c) => c.text)).toEqual([
			"Its fix ticket #9 is filed standalone with no blocking edge to #12, so nothing closes #12 again: POST failed: HTTP 502",
		]);
	});

	it("returns the filed ticket, naming the unposted note in its line, where the note on the cited ticket fails (#7353)", () => {
		const f = dropFiler(["Add the widget (#12)"], { 12: "closed" }, [], {
			refuseParent: Refused,
			commentFault: "gh: HTTP 502",
		});

		expect(f.filed()).toEqual({
			number: 9,
			line: "Filed #9: https://x/9; #12 not told of it: gh: HTTP 502",
		});
		expect(f.links).toEqual([[12, 9]]);
	});

	it("closes again, where no fix ticket was filed, the ticket a drop's commits cite that the lander reopened for its branch, once its work is on main; leaves one never reopened, closed, claimed or still blocked (#7930)", () => {
		const cites = ["Add the widget (#12)"];
		const reopened = { had: [{ n: 12, text: ReopenNote }] };
		const f = dropFiler(cites, { 12: "open" }, [], reopened);
		const never = dropFiler(cites, { 12: "open" });
		const closed = dropFiler(cites, { 12: "closed" }, [], reopened);
		const claimed = dropFiler(cites, { 12: "open" }, [], reopened);
		const blocked = dropFiler(cites, { 12: "open" }, [], {
			...reopened,
			blockers: { 12: [20] },
		});

		expect(f.closeCited(null)).toEqual([
			"closed #12 again, as the work of `queue/wt-1` dropped at aaaaaaaaa is on `main`",
		]);
		expect(f.closes).toEqual([
			{
				n: 12,
				comment: `Closed again by the queue lander: \`queue/wt-1\`, dropped at ${A}, which reopened it, has its work on \`main\` at ${M}, and no fix ticket was filed for it.`,
			},
		]);
		expect(never.closeCited(null)).toEqual([]);
		expect(closed.closeCited(null)).toEqual([]);
		expect(claimed.closeCited(null, [12])).toEqual([
			"#12 not closed again: a live session claims it",
		]);
		expect(blocked.closeCited(null)).toEqual([
			"#12 not closed again: #20 still blocks it",
		]);
		expect(f.closeCited(null, [], null)).toEqual([]);
		for (const g of [never, closed, claimed, blocked])
			expect(g.closes).toEqual([]);
	});

	it("settles a drop with no fix ticket and no commit off its base, as where main already holds its tip, closing again only the ticket its branch name owns (#8139)", () => {
		const owned: Drop = { ...DROP, name: "implement-12-abc" };
		const reopened = {
			had: [
				{
					n: 12,
					text: `Reopened by the queue lander: queue/implement-12-abc at ${A}, which cites it, was dropped.`,
				},
			],
		};
		const unowned = dropFiler([], { 12: "open" }, [], reopened);
		const f = dropFiler([], { 12: "open" }, [], reopened);

		expect(unowned.closeCited(null)).toEqual([]);
		expect(unowned.closes).toEqual([]);
		expect(f.closeCited(null, [], undefined, owned)).toEqual([
			"closed #12 again, as the work of `queue/implement-12-abc` dropped at aaaaaaaaa is on `main`",
		]);
		expect(f.closes.map((c) => c.n)).toEqual([12]);
	});

	it("closes again each ticket a fix ticket blocks that the lander reopened and that waits on it alone, naming main where the work landed; leaves one never reopened, one a live session claims, and one another issue still blocks (#7353)", () => {
		const build = () =>
			dropFiler([], {}, [], {
				blocked: { 9: [12, 13, 14, 15] },
				blockers: { 12: [9], 13: [9], 14: [9], 15: [9, 20] },
				had: [12, 14, 15].map((n) => ({ n, text: ReopenNote })),
			});
		const f = build();
		const unlanded = build();

		expect(f.closeCited(9, [14])).toEqual([
			"closed #12 again, as its fix ticket #9 is closed",
			"#14 not closed again: a live session claims it",
			"#15 not closed again: #20 still blocks it",
		]);
		unlanded.closeCited(9, [], null);

		expect(f.closes).toEqual([
			{
				n: 12,
				comment: `Closed again by the queue lander: its fix ticket #9, for \`queue/wt-1\` dropped at ${A}, is closed, and its work is on \`main\` at ${M}.`,
			},
		]);
		expect(unlanded.closes.map((c) => [c.n, c.comment])).toEqual([
			[
				12,
				`Closed again by the queue lander: its fix ticket #9, for \`queue/wt-1\` dropped at ${A}, is closed.`,
			],
			[14, expect.any(String)],
		]);
	});

	it("files under the trailing (#n) a subject closes on, not an earlier ticket it names, where the queue's name carries none (#6420)", () => {
		const f = dropFiler(
			["Re-measure the cpu-load guard after merging #6343 (#6342)"],
			{ 6342: "closed", 6343: "closed" },
		);

		f.said();

		expect(f.reopened).toEqual([6342]);
		expect(flag(f.files[0].args, "--parent")).toBe("6342");
	});

	it("takes a trailing (#n) on an older commit over a cite mid-subject on a newer one, and a first cite where no subject closes on one", () => {
		const trailing = dropFiler(["Tidy after #5", "Add the widget (#12)"], {
			5: "open",
			12: "open",
		});
		const first = dropFiler(["Tidy after #5 and #6"], { 5: "open" });

		trailing.said();
		first.said();

		expect(flag(trailing.files[0].args, "--parent")).toBe("12");
		expect(flag(first.files[0].args, "--parent")).toBe("5");
	});

	it("files under the ticket an implement-<n>- queue name carries over any its commits cite, naming the name where that ticket cannot be read (#6420)", () => {
		const name = "implement-6342-d5c548";
		const f = dropFiler(
			["Re-measure the cpu-load guard after merging #6343 (#6343)"],
			{ 6342: "closed", 6343: "closed" },
		);
		const unread = dropFiler(["Add the widget (#12)"], { 12: "open" });

		f.said({ name });
		unread.said({ name });

		expect(f.reopened).toEqual([6342]);
		expect(flag(f.files[0].args, "--parent")).toBe("6342");
		expect(flag(unread.files[0].args, "--standalone")).toBe(
			`#6342, which the name queue/${name} cites, could not be read or reopened: no issue #6342`,
		);
	});

	it("files standalone, naming the refusal, where file-issue refuses it under the cited ticket", () => {
		const f = dropFiler(["Add the widget (#12)"], { 12: "open" }, [], {
			refuseParent: "#12 is a wayfinder map's child",
		});

		expect(f.said()).toBe("Filed #9: https://x/9");

		expect(f.files.map((c) => c.args.includes("--parent"))).toEqual([
			true,
			false,
		]);
		expect(flag(f.files[1].args, "--standalone")).toBe(
			"file-issue refused it under #12, which a commit on queue/wt-1 cites: file-issue: #12 is a wayfinder map's child",
		);
	});

	it("files standalone where the cited ticket cannot be read", () => {
		const f = dropFiler(["Add the widget (#12)"]);

		f.said();

		expect(flag(f.files[0].args, "--standalone")).toBe(
			"#12, which a commit on queue/wt-1 cites, could not be read or reopened: no issue #12",
		);
	});

	it("files a ticket whose title resembles open issues' by naming as distinct the ones file-issue's own read lists (#7168; pairs with \"files standalone where no commit cites a ticket\")", () => {
		const f = dropFiler(["Tidy"], {}, [], { similar: [5, 6] });

		expect(f.said()).toBe("Filed #9: https://x/9");
		expect(
			f.files.map((c) =>
				c.args.includes("--distinct-from")
					? flag(c.args, "--distinct-from")
					: null,
			),
		).toEqual([null, "5,6"]);
	});

	it("files an unassigned takes:implement sub-issue of the ticket the newest citing commit cites, titled by the queue ref's name alone, naming the ref, sha, dropped ref, conflicted files and the trailer that settles a changed re-landing", () => {
		const f = dropFiler(["Tidy", "Add the widget (#12)", "Start (#40)"], {
			12: "open",
		});

		expect(f.filed()).toEqual({ number: 9, line: "Filed #9: https://x/9" });

		const [{ args, input }] = f.files;
		expect(f.ranges).toEqual([`${M}..${A}`]);
		expect(flag(args, "--parent")).toBe("12");
		expect(flag(args, "--title")).toBe(
			"Fix queue/wt-1, dropped by the queue lander: Tidy",
		);
		expect(args).toEqual(
			expect.arrayContaining(["takes:implement", "kind:ticket"]),
		);
		expect(args).not.toContain("--assign-self");
		expect(input).toContain(`\`queue/wt-1\` at ${A}`);
		expect(input).toContain(`onto \`main\` at ${M}`);
		expect(input).toContain("- `x.js`\n- `y.js`");
		expect(input).toContain(`- \`dropped/wt-1\` at ${A}, this drop`);
		expect(input).toContain(`\`Relands: ${A}\`: once`);
	});

	it("files standalone where no commit cites a ticket, naming a merge's refusal as its evidence", () => {
		const f = dropFiler(["Tidy"]);

		f.said({
			cause: {
				kind: "refused",
				name: "wt-1",
				reason: "FAIL: rule:x\nrun: fix ```x```",
			},
		});

		const [{ args, input }] = f.files;
		expect(flag(args, "--standalone")).toBe(
			"No commit on queue/wt-1 cites a ticket of this repo.",
		);
		expect(input).toContain(
			"its merge was refused, the refusal's verdict lines and its end:\n\n```text\nFAIL: rule:x\nrun: fix '''x'''\n```\n",
		);
	});

	it("quotes each row a refused merge did not carry and its reason, where the gate said so more than 40 lines before its end (#4800)", () => {
		const f = dropFiler(["Tidy"]);
		const remedy = Array.from({ length: 60 }, (_, i) => `  rule: ${i}`);

		f.said({
			cause: {
				kind: "refused",
				name: "wt-1",
				reason: parseGateRefusal(
					[
						"OK: a linked worktree",
						"not carried scripts/a.js — both sides changed scripts/lib/x.js.",
						"not carried scripts/b.js — it is not fresh on HEAD.",
						"The fault(s) below are NOT in HEAD — this commit adds them:",
						"  findings: scripts/a.js — the guard changed since the last review",
						"  findings: scripts/b.js — the guard changed since the last review",
						"This commit leaves the guard-registry anchor(s) above expired (#2617).",
						...remedy,
						"FAIL: 2 fault(s) this commit adds",
					].join("\n"),
				),
			},
		});

		expect(f.files[0].input).toContain(
			"```text\n[…]\nnot carried scripts/a.js — both sides changed scripts/lib/x.js.\nnot carried scripts/b.js — it is not fresh on HEAD.\nThe fault(s) below are NOT in HEAD — this commit adds them:\n  findings: scripts/a.js — the guard changed since the last review\n  findings: scripts/b.js — the guard changed since the last review\n[…]\n  rule: 21\n",
		);
		expect(f.files[0].input).toContain(
			"  rule: 59\nFAIL: 2 fault(s) this commit adds\n```\n",
		);
	});

	it("names the one command that settles a refusal whose every fault is a row both sides' library changes left stale, and none where another fault stands (#6504)", () => {
		const settled = dropFiler(["Tidy"]);
		const mixed = dropFiler(["Tidy"]);
		const buildRefusal = (...extra: string[]) => ({
			cause: {
				kind: "refused" as const,
				name: "wt-1",
				reason: parseGateRefusal(
					[
						"not carried scripts/a.js — both sides changed scripts/lib/x.js.",
						"not carried scripts/b.js — both sides changed scripts/lib/x.js, scripts/lib/y.js.",
						"The fault(s) below are NOT in HEAD — this commit adds them:",
						"  findings: scripts/a.js — the guard changed since the last review",
						"  findings: scripts/b.js — the guard changed since the last review",
						...extra,
						"FAIL: 2 fault(s) this commit adds",
					].join("\n"),
				),
			},
		});

		const cut = dropFiler(["Tidy"]);
		settled.said(buildRefusal());
		mixed.said(buildRefusal("FAIL: an earlier gate's verdict"));
		cut.said({
			cause: {
				kind: "refused",
				name: "wt-1",
				reason: parseGateRefusal(
					[
						"not carried scripts/a.js — both sides changed scripts/lib/x.js.",
						`not carried scripts/b.js — both sides changed ${Array.from({ length: 30 }, (_, i) => `scripts/lib/f${i}.js`).join(", ")}.`,
						...Array.from({ length: 45 }, (_, i) => `  rule: ${i}`),
						"FAIL: 2 fault(s) this commit adds",
					].join("\n"),
				),
			},
		});

		expect(settled.files[0].input).toContain(
			"\n```\n\nEvery row it did not carry went stale because `main` also changed `scripts/lib/x.js`, `scripts/lib/y.js` after this branch last merged it, and git's merge of it conflicted or the merge staged other bytes, so no review covers both changes (#4514, #6784). Read `main`'s side, `git log -p aaaaaaaaa..fffffffff -- scripts/lib/x.js scripts/lib/y.js`, and re-read each row's rules against it. Then one command merges fffffffff alone, re-anchors just these rows in that merge and pushes:\n\n" +
				`    node scripts/session-checkout.js land --review ${M} scripts/a.js scripts/b.js\n`,
		);
		expect(mixed.files[0].input).not.toContain("land --review");
		expect(cut.files[0].input).toContain(
			"`scripts/lib/f12.js`, … after this branch last merged it, and git's merge of it conflicted or the merge staged other bytes, so no review covers both changes (#4514, #6784). Read `main`'s side, `git log -p aaaaaaaaa..fffffffff`, and",
		);
		expect(cut.files[0].input).toContain(
			`land --review ${M} scripts/a.js scripts/b.js\n`,
		);
	});

	it("names the type-check a red failed and its first errors, never the whole suite naming no file (#4800)", () => {
		const f = dropFiler(["Tidy"]);
		const iso = "c".repeat(40);
		const typecheck = [
			"scripts/lib/a.js(3,7): error TS2322: Type 'string' is not assignable to type 'number'.",
			"scripts/b.js(9,1): error TS2304: Cannot find name 'c'.",
		];
		const red = { kind: "red" as const, name: "wt-1", iso };

		f.said({ cause: { ...red, files: [], typecheck } });
		const collision = {
			kind: "collision" as const,
			name: "wt-1",
			step: iso,
			after: [],
		};
		f.said({ cause: { ...collision, files: ["x.test.ts"], typecheck: [] } });
		f.said({ cause: { ...collision, files: [], typecheck } });
		f.said({ cause: { ...red, files: ["x.test.ts"], typecheck } });

		const [alone, both, collided, redBoth] = f.files.map((x) => x.input);
		const quoted = `its first errors:\n\n\`\`\`text\n${typecheck.join("\n")}\n\`\`\``;
		expect(redBoth).toContain(
			`- \`x.test.ts\`\n\nIt also failed the type-check twice, where \`main\` passes it, ${quoted}`,
		);
		expect(alone).toContain(
			`as ${iso}, it failed the type-check twice, where \`main\` passes it, ${quoted}`,
		);
		expect(alone).not.toContain("naming no file");
		expect(alone).toContain(
			`- [ ] aaaaaaaaa's change passes the type-check merged onto \`main\`, and is pushed to the fixing session's own queue ref, descending from aaaaaaaaa or carrying a \`Relands: ${A}\` line.`,
		);
		expect(both).toContain(
			"- `x.test.ts`\n\nIt also failed the type-check twice, whose errors its log did not name",
		);
		expect(both).toContain(
			"change passes each file above and the type-check merged onto `main`",
		);
		expect(collided).toContain(
			`as ${iso}, it failed the type-check twice, ${quoted}`,
		);
	});

	it("names a member red alone twice by its isolation commit, its failing files and their pass on main, or the whole suite where it named none", () => {
		const f = dropFiler(["Tidy"]);
		const iso = "c".repeat(40);

		f.said({
			cause: { kind: "red", name: "wt-1", files: ["x.test.ts"], iso },
		});
		f.said({ cause: { kind: "red", name: "wt-1", files: [], iso } });

		const [{ input }, unnamed] = f.files;
		expect(unnamed?.input).toContain(
			"failed the whole suite twice, naming no file, where `main` passes it",
		);
		expect(input).toContain(`onto \`main\` at ${M} as ${iso}`);
		expect(input).toContain("failed these files twice, which pass on `main`");
		expect(input).toContain("- `x.test.ts`");
		expect(input).toContain(
			`- [ ] aaaaaaaaa's change passes each file above merged onto \`main\`, and is pushed to the fixing session's own queue ref, descending from aaaaaaaaa or carrying a \`Relands: ${A}\` line.`,
		);
	});

	it("names a member, or a collision's step, whose tree fired no CI run (#4571)", () => {
		const f = dropFiler(["Tidy"]);
		const iso = "c".repeat(40);
		const step = "d".repeat(40);

		f.said({
			cause: { kind: "red", name: "wt-1", files: [], iso, noRun: true },
		});
		f.said({
			cause: {
				kind: "collision",
				name: "wt-1",
				files: [],
				step,
				after: [],
				noRun: true,
			},
		});

		const [alone, collided] = f.files.map((x) => x.input);
		expect(alone).toContain(
			`onto \`main\` at ${M} as ${iso}, no CI run fired for this tree, twice, and it changes the suite's workflow file from \`main\`'s`,
		);
		expect(collided).toContain("each member of its batch passed alone");
		expect(collided).toContain(
			`as ${step}, no CI run fired for this tree, twice, and it changes the suite's workflow file from \`main\`'s`,
		);
		expect(alone).toContain(
			"- [ ] aaaaaaaaa's change, merged onto `main`, fires a CI run on the lander's refs that passes the whole suite",
		);
	});

	it("names a collision's step, the members landed before it and its failing files, or the whole suite where it named none", () => {
		const f = dropFiler(["Tidy"]);
		const step = "d".repeat(40);
		const collision = {
			kind: "collision" as const,
			name: "wt-1",
			step,
			after: ["wt-0"],
		};

		f.said({ cause: { ...collision, files: ["x.test.ts"] } });
		f.said({ cause: { ...collision, files: [] } });

		const [named, unnamed] = f.files.map((x) => x.input);
		expect(named).toContain("each member of its batch passed alone");
		expect(named).toContain(`after \`queue/wt-0\` landed, as ${step}`);
		expect(named).toContain("- `x.test.ts`");
		expect(unnamed).toContain("failed the whole suite twice, naming no file");
		expect(unnamed).toContain(
			`- [ ] aaaaaaaaa's change passes the whole suite merged onto \`main\`, and is pushed to the fixing session's own queue ref, descending from aaaaaaaaa or carrying a \`Relands: ${A}\` line.`,
		);
	});

	it("names each open ticket under its placement checked past rule:size-line, as each drop is its own fix", () => {
		const f = dropFiler(["Add the widget (#12)"], { 12: "open" }, [], {
			units: { 12: [13, 14], null: [20] },
		});
		const g = dropFiler(["Tidy"], {}, [], { units: { null: [20] } });

		f.said();
		g.said();

		expect(flag(f.files[0].args, "--size-line-checked")).toBe("13,14");
		expect(flag(g.files[0].args, "--size-line-checked")).toBe("20");
	});

	it("throws a FilingRefusedError carrying file-issue's whole refusal where it refuses it standalone too, exiting 2", () => {
		const f = dropFiler(["Add the widget (#12)"], { 12: "open" }, [], {
			status: 2,
			stderr:
				"file-issue: the Rulings: line does not hold:\n  - it leaves out R1\nNothing filed.\n",
		});

		let thrown: unknown;
		try {
			f.said();
		} catch (err) {
			thrown = err;
		}
		expect(thrown).toBeInstanceOf(FilingRefusedError);
		expect(String(thrown)).toContain(
			"not filed: file-issue: the Rulings: line does not hold:\n  - it leaves out R1\nNothing filed.",
		);
		expect(f.files.map((r) => r.args.includes("--standalone"))).toEqual([
			false,
			true,
		]);
	});

	it("throws a plain error, for the next run to file again, where file-issue exits 1", () => {
		const f = dropFiler(["Tidy"], {}, [], { status: 1 });

		expect(() => f.said()).toThrow(
			"fix ticket for a commit on queue/wt-1 not filed: file-issue: rule:x refused it",
		);
		expect(() => f.said()).not.toThrow(FilingRefusedError);
	});

	// GitHub refuses an issue body or comment past 65,536 characters: https://github.com/dead-claudia/github-limits
	const BodyLimit = 65_536;
	const Advisory =
		'file-issue: the body says "sessions" but declares no key sessions; if it is on that subject, declare it and name R1\n';

	it("files standalone naming the line file-issue refused it with under the cited ticket, not an advisory it printed first (#7930)", () => {
		const f = dropFiler(["Add the widget (#12)"], { 12: "closed" }, [], {
			refuseParent: Refused,
			advisory: Advisory,
		});

		f.said();

		expect(flag(f.files[1].args, "--standalone")).toBe(
			`file-issue refused it under #12, which a commit on queue/wt-1 cites: file-issue: ${Refused}`,
		);
	});

	it("names file-issue's own refusing line, not an advisory it printed first, where it exits 1 (#7930)", () => {
		const f = dropFiler(["Tidy"], {}, [], {
			status: 1,
			advisory: Advisory,
			stderr: "file-issue: gh issue create failed (HTTP 422).\nSearch first.\n",
		});

		expect(() => f.said()).toThrow(
			/^fix ticket for a commit on queue\/wt-1 not filed: file-issue: gh issue create failed \(HTTP 422\)\.$/,
		);
	});

	it("names the thrown error's line, not an advisory printed before it, where file-issue crashed (#7930)", () => {
		const f = dropFiler(["Tidy"], {}, [], {
			status: 1,
			advisory: Advisory,
			stderr:
				"/r/scripts/lib/x.js:9\n  throw e;\n  ^\n\nTypeError: x is not a function\n    at y (/r/scripts/lib/x.js:9:3)\n",
		});

		expect(() => f.said()).toThrow(
			/^fix ticket for a commit on queue\/wt-1 not filed: TypeError: x is not a function$/,
		);
	});

	const Unfiled = `The queue lander could not file the fix ticket for queue/wt-1 at ${A}, which cites this ticket`;

	it("comments once with the whole refusal on a cited ticket it reopened, where the fix ticket files neither under it nor standalone (#7930)", () => {
		const f = dropFiler(["Add the widget (#12)"], { 12: "closed" }, [], {
			refuseParent: Refused,
			status: 2,
			advisory: Advisory,
			stderr:
				"file-issue: the Rulings: line does not hold:\n  - it leaves out R1\nNothing filed.\n",
		});

		expect(() => f.said()).toThrow(FilingRefusedError);
		expect(f.reopens.map((r) => r.n)).toEqual([12]);
		expect(f.comments).toEqual([
			{
				n: 12,
				text: `${Unfiled}, so it stays reopened with none.${ReopenWhy}\n\nfile-issue refused it under #12, which a commit on queue/wt-1 cites: file-issue: ${Refused}. Standalone it refused it too:\n\n\`\`\`text\nfile-issue: the Rulings: line does not hold:\n  - it leaves out R1\nNothing filed.\n\`\`\`\n`,
			},
		]);

		const retry = dropFiler(["Add the widget (#12)"], { 12: "open" }, [], {
			refuseParent: Refused,
			status: 1,
			had: [
				{ n: 12, text: ReopenNote },
				{ n: 12, text: f.comments[0]?.text ?? "" },
			],
		});
		expect(() => retry.said()).toThrow(Error);
		expect(retry.reopens).toEqual([]);
		expect(retry.comments).toEqual([]);
	});

	it("leaves closed, and files standalone, a cited ticket an earlier run reopened and could not file under, and comments on no ticket it never reopened (#7930)", () => {
		const closedAgain = dropFiler(
			["Add the widget (#12)"],
			{ 12: "closed" },
			[],
			{
				had: [{ n: 12, text: `${Unfiled}, so it stays reopened with none.` }],
			},
		);
		const never = dropFiler(["Add the widget (#12)"], { 12: "open" }, [], {
			refuseParent: Refused,
			status: 1,
		});

		expect(closedAgain.said()).toBe("Filed #9: https://x/9");
		expect(() => never.said()).toThrow(Error);

		expect(closedAgain.reopens).toEqual([]);
		expect(closedAgain.comments).toEqual([]);
		expect(flag(closedAgain.files[0].args, "--standalone")).toBe(
			"#12, which a commit on queue/wt-1 cites, is closed, and an earlier run reopened it for this drop and could not file its fix ticket: not reopened again",
		);
		expect(never.comments).toEqual([]);
	});

	it("clips a refusing line past the limit before writing it into the standalone body, as a 100 KB advisory once pushed it past GitHub's body limit (#7930)", () => {
		const huge = `${"R7738-2 says so. ".repeat(BodyLimit)}Nothing filed.`;
		const f = dropFiler(["Add the widget (#12)"], { 12: "closed" }, [], {
			refuseParent: huge,
		});

		f.said();

		const why = flag(f.files[1].args, "--standalone") ?? "";
		expect(why).toMatch(
			/^file-issue refused it under #12, which a commit on queue\/wt-1 cites: file-issue: R7738-2 says so\./,
		);
		expect(why.length).toBeLessThan(BodyLimit / 10);
	});

	it("records only file-issue's refusal, clipped, where it refuses it standalone after printing advisories, exiting 2 (#7930)", () => {
		const f = dropFiler(["Tidy"], {}, [], {
			status: 2,
			advisory: Advisory.repeat(BodyLimit / Advisory.length + 1),
			stderr: `file-issue: Open issues whose titles resemble this one?\n${"  #8 (9.3) Fix x\n".repeat(BodyLimit / 16)}Nothing filed: #8 is not yet checked.\n`,
		});

		let thrown: unknown;
		try {
			f.said();
		} catch (err) {
			thrown = err;
		}
		expect(thrown).toBeInstanceOf(FilingRefusedError);
		const message = String((thrown as Error).message);
		expect(message).toMatch(
			/^fix ticket for a commit on queue\/wt-1 not filed: file-issue: Open issues whose titles resemble this one\?\n {2}#8/,
		);
		expect(message).not.toContain("declares no key");
		expect(message).toMatch(/\nNothing filed: #8 is not yet checked\.$/);
		expect(message.length).toBeLessThan(BodyLimit / 4);
	});

	it("names in its line a refusal it could not post on the cited ticket it reopened (#7930)", () => {
		const f = dropFiler(["Add the widget (#12)"], { 12: "closed" }, [], {
			refuseParent: Refused,
			status: 1,
			commentFault: "gh: HTTP 502",
		});

		expect(() => f.said()).toThrow(
			"fix ticket for a commit on queue/wt-1 not filed: file-issue: rule:x refused it; #12 not told of it: gh: HTTP 502",
		);
	});

	it("throws, filing nothing, where the member has no commit off main", () => {
		const f = dropFiler([]);

		expect(() => f.said()).toThrow(
			"queue/wt-1 at aaaaaaaaa has no commit off fffffffff",
		);
		expect(f.files).toEqual([]);
	});
});
