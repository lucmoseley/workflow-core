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
import { hostFindingsStore } from "./lib/findings-log-store.mts";
import {
	COMMENT,
	DECISION,
	MAP,
	ME,
	resolveTicketSandbox,
	TRAILER,
} from "./lib/resolve-ticket-testkit.ts";

const {
	sb,
	state,
	put,
	read,
	setUp,
	run,
	readCalls,
	readWrites,
	posted,
	claimed,
	readActs,
	readMapLines,
	untouched,
} = resolveTicketSandbox();

describe("the open sub-issues it refuses to strand (#3637)", () => {
	const buildChild = (
		number: number,
		kidState: string,
		repo = "acme/widgets",
	) => ({
		number,
		state: kidState,
		title: `child ${number}`,
		html_url: `https://github.com/${repo}/issues/${number}`,
	});

	it.each([
		["completed", COMMENT, DECISION],
		[
			"not planned",
			"Dropped.\n\n**Bound:** read the ticket.\n",
			[...DECISION, "--reason", "not planned"],
		],
	])(
		"refuses a %s close with an open child, naming it and the remedy",
		(_, comment, args) => {
			setUp();
			put("subs.json", [
				buildChild(535, "closed"),
				buildChild(536, "open"),
				buildChild(9, "open", "acme/other"),
			]);
			const r = run(args, comment);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("#534 has 2 open sub-issues");
			expect(r.stderr).toContain("#536 (child 536)");
			expect(r.stderr).toContain("acme/other#9 (child 9)");
			expect(r.stderr).not.toContain("#535");
			expect(r.stderr).toContain("takes:children");
			expect(r.stderr).toContain(
				"closing its last child through resolve-ticket.js moves it to takes:triage; a close elsewhere waits for the refill loop's next container sweep",
			);
			untouched();
		},
	);

	it("closes once every child is closed", () => {
		setUp();
		put("subs.json", [buildChild(535, "closed"), buildChild(536, "closed")]);
		const r = run(DECISION);
		expect(r.status).toBe(0);
		expect(JSON.parse(read("issue.json")).state).toBe("closed");
	});
});

describe("the takes:children parent its close leaves childless (#6537)", () => {
	const buildKid = (number: number, kidState: string) => ({
		number,
		state: kidState,
		title: `child ${number}`,
		url: `https://api.github.com/repos/acme/widgets/issues/${number}`,
	});
	const readParentLabels = () =>
		(JSON.parse(read("parent.json")).labels as { name: string }[]).map(
			(l) => l.name,
		);

	it.each([
		[["takes:children"], "its last child has closed, so /triage decides"],
		[["takes:children", "kind:spec"], "spec-commits.js 528"],
	])(
		"retags a %j parent takes:triage in the same call, printing why",
		(labels, why) => {
			setUp({ parentLabels: labels });
			put("parent-subs.json", [buildKid(533, "closed"), buildKid(534, "open")]);
			const r = run([]);
			expect(r.status).toBe(0);
			expect(readParentLabels()).toEqual([
				...labels.filter((l) => l !== "takes:children"),
				"takes:triage",
			]);
			expect(r.stdout).toContain("parent #528: takes:children → takes:triage");
			expect(r.stdout).toContain(why);
		},
	);

	it("takes the child it just closed as closed where the sub-issue read still lists it open", () => {
		setUp({ parentLabels: ["takes:children"] });
		put("parent-subs.json", [buildKid(534, "open")]);
		put("parent-subs-stale", "");
		expect(run([]).status).toBe(0);
		expect(readParentLabels()).toEqual(["takes:triage"]);
	});

	it("leaves a parent that still has another open child", () => {
		setUp({ parentLabels: ["takes:children"] });
		put("parent-subs.json", [buildKid(533, "open"), buildKid(534, "open")]);
		const r = run([]);
		expect(r.status).toBe(0);
		expect(readParentLabels()).toEqual(["takes:children"]);
		expect(readWrites().filter((c) => c.startsWith("issue edit"))).toEqual([]);
	});

	it("leaves a parent that is no container", () => {
		setUp({ parentLabels: ["takes:triage"] });
		put("parent-subs.json", [buildKid(534, "open")]);
		expect(run([]).status).toBe(0);
		expect(readCalls().some((c) => c.includes("528/sub_issues"))).toBe(false);
	});

	it("exits 1 after the close where the parent's repo cannot be read, saying it was not retagged", () => {
		setUp({ parentLabels: ["takes:children"] });
		const issue = JSON.parse(read("issue.json"));
		put("issue.json", {
			...issue,
			parent_issue_url: "https://api.github.com/acme/528",
		});
		const r = run([]);
		expect(r.status).toBe(1);
		expect(JSON.parse(read("issue.json")).state).toBe("closed");
		expect(readParentLabels()).toEqual(["takes:children"]);
		expect(r.stderr).toContain(
			"its repo could not be read, so it was not retagged",
		);
	});

	it("exits 1 after the close where the parent's children cannot be read, printing the retag to run", () => {
		setUp({ parentLabels: ["takes:children"] });
		put("parent-subs-fail", "");
		const r = run([]);
		expect(r.status).toBe(1);
		expect(JSON.parse(read("issue.json")).state).toBe("closed");
		expect(readParentLabels()).toEqual(["takes:children"]);
		expect(r.stderr).toContain(
			"gh issue edit 528 --repo acme/widgets --add-label takes:triage --remove-label takes:children",
		);
		expect(claimed()).toBe(false);
	});
});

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

describe("the map append", () => {
	it("exits 1 naming the map when it has no Decisions so far section, writing nothing", () => {
		setUp({ map: "## Something else\n\nbody\n" });
		const r = run(DECISION);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("map #528 has no '## Decisions so far'");
		untouched();
	});

	it("exits 1 when a neighbour's Decisions line vanishes during the append, quoting the lost line and keeping its own", () => {
		setUp();
		put("clobber", "## Decisions so far\n\n## Not yet specified\n\nfog\n");
		const r = run(DECISION);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("- #530 — neighbour's line");
		expect(readMapLines()).toEqual(["- #534 — one call resolves"]);
	});
});

describe("the gated issues a close names (#6539)", () => {
	const Gate =
		"**Gated until:** 2999-12-06 — only the republish to both fixed links is left";

	const putOpen = () =>
		put("open.json", [
			{ number: 385, title: "Widen two reference pages", body: `x\n${Gate}\n` },
			{ number: 400, title: "Never named", body: `x\n${Gate}\n` },
		]);

	it("prints the gated sibling its parent's body names, with its gate line, and not one left unnamed", () => {
		setUp({
			parentLabels: ["kind:spec"],
			map: "The pages' layout is #385's.\n",
		});
		putOpen();
		const r = run([]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("GATES TO RE-JUDGE — #534's close names 1");
		expect(r.stdout).toContain("#385  Widen two reference pages");
		expect(r.stdout).toContain(Gate);
		expect(r.stdout).not.toContain("#400");
	});

	it("prints no gate a wayfinder:map parent's body names, whose list names most of its children (#7473)", () => {
		setUp({ map: `${MAP}\nThe pages' layout is #385's.\n` });
		putOpen();
		const r = run(DECISION);
		expect(r.status).toBe(0);
		expect(r.stdout).not.toContain("GATES TO RE-JUDGE");
		expect(r.stdout).not.toContain("#385");
	});

	it("prints the gated issue its resolution comment names", () => {
		setUp({ parentLabels: null });
		putOpen();
		const r = run([], COMMENT.replace("Done.", "Done; overtakes #385."));
		expect(r.stdout).toContain("#385  Widen two reference pages");
	});

	it("warns and still closes where the open issues cannot be read", () => {
		setUp({ parentLabels: ["kind:spec"], map: "#385\n" });
		put("open-fail", "");
		const r = run([]);
		expect(r.status).toBe(0);
		expect(r.stderr).toContain(
			"#534 is closed, but the open gated issues it names were not read",
		);
		expect(JSON.parse(read("issue.json")).state).toBe("closed");
	});
});

describe("a re-run after a partial failure", () => {
	it("posts no second comment when the close failed, and finishes the close", () => {
		setUp();
		put("close-fails", "");
		const first = run(DECISION);
		expect(first.status).toBe(1);
		expect(first.stderr).toContain("Re-run to finish");
		expect(posted()).toBe(1);
		expect(claimed()).toBe(true);
		expect(readActs()).toEqual([]);

		fs.rmSync(state("close-fails"));
		const again = run(DECISION);
		expect(again.status).toBe(0);
		expect(again.stdout).toContain("not posted again");
		expect(posted()).toBe(1);
		expect(JSON.parse(read("issue.json")).state).toBe("closed");
		expect(readMapLines()).toHaveLength(1);
	});

	it("retries no close on a closed issue and adds no second map line", () => {
		setUp();
		put("edit-fails", "");
		expect(run(DECISION).status).toBe(1);
		expect(readMapLines()).toEqual([]);

		fs.rmSync(state("edit-fails"));
		const again = run(DECISION);
		expect(again.status).toBe(0);
		expect(again.stdout).toContain("already closed");
		expect(readMapLines()).toHaveLength(1);

		const third = run(DECISION);
		expect(third.status).toBe(0);
		expect(posted()).toBe(1);
		expect(readCalls().filter((c) => c.startsWith("issue close"))).toHaveLength(
			1,
		);
		expect(readMapLines()).toHaveLength(1);
		expect(readActs()).toEqual(["close acme/widgets#534"]);
	});
});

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
