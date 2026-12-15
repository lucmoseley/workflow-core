// @vitest-environment node
// #7986

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { commitAll, gitRepo } from "./lib/arbiter-testkit.ts";
import {
	COMMENT,
	DECISION,
	resolveTicketSandbox,
} from "./lib/resolve-ticket-testkit.ts";

const { sb, state, put, read, setUp, run, readCalls, posted } =
	resolveTicketSandbox();

describe("a review record in the close comment (#3846)", () => {
	const gitHere = (...args: string[]) =>
		execFileSync("git", args, { cwd: sb.repo, encoding: "utf8" }).trim();
	const Tier =
		"**Review tier:** escalated — secret handling; not mission-critical.";
	const Head =
		"**Review findings:** base aaaaaaa1, reviewed bbbbbbb2, landed ccccccc3";
	const onTicket = (...bodies: string[]) =>
		put(
			"comments.json",
			bodies.map((body) => ({
				user: { login: "me" },
				body,
				created_at: "2026-11-01T12:00:00Z",
			})),
		);
	const closing = (record: string) =>
		`${COMMENT}**Door:** two-way — revert it.\n${record}\n`;
	const refused = (record: string, text: string) => {
		const before = posted();
		const r = run(DECISION, closing(record));
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(text);
		expect(r.stderr).toContain("Nothing written.");
		expect(posted()).toBe(before);
		expect(JSON.parse(read("issue.json")).state).toBe("open");
	};
	const passes = (record: string) => {
		const r = run(DECISION, closing(record));
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(JSON.parse(read("issue.json")).state).toBe("closed");
	};

	it("refuses a note after the landed sha, naming the remedy, under a tier on an earlier comment or its own", () => {
		setUp();
		onTicket(Tier);
		refused(
			`${Head} (queued on landing), paths a.ts`,
			"record not in the form",
		);
		onTicket();
		refused(
			`${Tier}\n${Head.replace("ccccccc3", "pending (ccccccc3 on landing)")}`,
			"need not have reached main yet",
		);
	});

	it("refuses disposition lines cut off from their record", () => {
		setUp();
		onTicket(Tier);
		refused(
			`${Head}, paths a.ts\nThe findings were:\n- FIXED: a leak (Focus)`,
			"1 - FIXED, - TICKETED or - LOGGED line past a line that ends its list",
		);
	});

	it("passes a plain pushed sha with its list straight under it, prose after", () => {
		setUp();
		onTicket(Tier);
		passes(
			`${Head}, paths a.ts\n- FIXED: a leak (Focus)\nFocus 1, Standards 0.`,
		);
	});

	it("passes a LOGGED line naming its fingerprint, inside the list (#8129)", () => {
		setUp();
		onTicket(Tier);
		passes(
			`${Head}, paths a.ts\n- LOGGED (fingerprint \`scripts/lib/a.js read-cwd defect\`): a corner it exposed (Spec)`,
		);
	});

	it("passes prose under a record whose defects sit under the next, as #3737's does", () => {
		setUp();
		onTicket(Tier);
		passes(
			`${Head}, paths a.ts\nIts defects are under the next.\n${Head.replace("ccccccc3", "ddddddd4")}, paths b.ts\n- FIXED: a leak (Focus)`,
		);
	});

	it("passes an ordinary review report with no counted tier above it, a backticked mention, and a declined line past the prose", () => {
		setUp();
		onTicket("**Review tier:** standard");
		passes("**Review findings:** 2 fixed, 1 declined.");
		setUp();
		onTicket(Tier);
		passes(
			`\`**Review findings:** base <sha>\` names the form.\n${Head}\nProse.\n- DECLINED: not one (Spec)`,
		);
	});

	it("reads a dash with no space as a disposition line, so one past prose is refused", () => {
		setUp();
		onTicket(Tier);
		refused(
			`${Head}, paths a.ts\n-FIXED: a leak (Focus)\nProse.\n-TICKETED #9: a lock (Spec)`,
			"1 - FIXED, - TICKETED or - LOGGED line past a line that ends its list",
		);
	});

	it.each([
		[
			3817,
			"**Review findings:** base fa86cc9ed7c333202bc6b4e5c4939f1934f45641, reviewed 22018e4b7e5113b0a141a9db4f82a6203cf45fe3, landed 88a44510b, paths scripts/lib/read-hidden.js scripts/write-secret.js. scripts/write-secret.test.ts and docs/test-read-edges.json joined with the fixes.",
			'"scripts/write-secret.js."',
		],
		[
			3826,
			"**Review findings:** base `88a44510be20f03e872e02ed3b05e0b496d58577`, reviewed `98f36d9c9a871ecd5c577b1f7b08856bd0e1b398`, landed `6a459da0c`, paths `scripts/lib/read-hidden.js,scripts/test_write_secret_tty.py`. Landed names the commit queued on `landing`, not yet on `main`.",
			'"scripts/test_write_secret_tty.py. Landed names the commit queued on landing"',
		],
		[
			2085,
			"**Review findings:** base 23f76f5f0305f7a3dd6768e82d27557778208484, reviewed 75982fd5ef153713a69fd079009076d5b795bde1, landed 19ba39677, paths scripts/lib/atomic-write.js, scripts/lib/atomic-write.test.ts and the 27 routed sites, tests and manifest in that commit",
			'"scripts/lib/atomic-write.test.ts and the 27 routed sites"',
		],
	])(
		"refuses #%s's filed record, the note read as paths (#3907)",
		(_, record, entry) => {
			setUp();
			onTicket(Tier);
			refused(record, entry);
		},
	);

	it("refuses a path-shaped entry the record's replay never changed, judged in this checkout (#3907)", () => {
		setUp();
		onTicket(Tier);
		gitRepo(sb);
		commitAll(sb, "seed");
		const base = gitHere("rev-parse", "HEAD");
		fs.writeFileSync(path.join(sb.repo, "changed.ts"), "1\n");
		commitAll(sb, "Change");
		const landed = gitHere("rev-parse", "HEAD");
		const head = `**Review findings:** base ${base}, reviewed ${landed}, landed ${landed}`;
		refused(`${head}, paths changed.ts other.ts`, "no note after them");
		refused(`${head}, paths changed.ts other.ts`, '"other.ts"');
		passes(`${head}, paths changed.ts`);
	});

	it("refuses a record under no tier or the standard tier, naming the tier owed (#3907)", () => {
		setUp();
		onTicket();
		refused(`${Head}, paths a.ts`, "under no tier line");
		onTicket("**Review tier:** standard");
		refused(`${Head}, paths a.ts`, "under the tier standard");
		refused(`${Head}, paths a.ts`, "as plain prose");
	});

	it("refuses a record under a tier in no known word on an earlier comment (#3907)", () => {
		setUp();
		onTicket("**Review tier:** mission critical");
		refused(`${Head}, paths a.ts`, "under the tier mission");
	});

	it("refuses a base this checkout does not hold, and takes a directory the replay changes under as a path (#3907)", () => {
		setUp();
		onTicket(Tier);
		gitRepo(sb);
		commitAll(sb, "seed");
		const base = gitHere("rev-parse", "HEAD");
		fs.mkdirSync(path.join(sb.repo, "dir"));
		fs.writeFileSync(path.join(sb.repo, "dir", "a.ts"), "1\n");
		commitAll(sb, "Change");
		const landed = gitHere("rev-parse", "HEAD");
		refused(
			`**Review findings:** base ${"e".repeat(40)}, reviewed ${landed}, landed ${landed}, paths dir`,
			"naming the base its review ran from",
		);
		passes(
			`**Review findings:** base ${base}, reviewed ${landed}, landed ${landed}, paths dir ./dir/a.ts`,
		);
	});

	const buildReplay = () => {
		gitRepo(sb);
		fs.mkdirSync(path.join(sb.repo, "dir"));
		fs.writeFileSync(path.join(sb.repo, "untouched.ts"), "0\n");
		fs.writeFileSync(path.join(sb.repo, "dir", "a.ts"), "0\n");
		commitAll(sb, "seed");
		const base = gitHere("rev-parse", "HEAD");
		fs.mkdirSync(path.join(sb.repo, "docs"), { recursive: true });
		fs.writeFileSync(path.join(sb.repo, "dir", "a.ts"), "1\n");
		fs.writeFileSync(path.join(sb.repo, "docs", "my file.md"), "1\n");
		commitAll(sb, "Change");
		const landed = gitHere("rev-parse", "HEAD");
		return (paths: string) =>
			`**Review findings:** base ${base}, reviewed ${landed}, landed ${landed}, paths ${paths}`;
	};

	it("refuses a path its replay leaves unchanged with a remedy that, followed, clears it (#4050)", () => {
		setUp();
		onTicket(Tier);
		const record = buildReplay();
		refused(
			record("dir/a.ts,untouched.ts"),
			'write the record with the marker\'s paths= less any of "untouched.ts" it names',
		);
		passes(record("dir/a.ts"));
	});

	it.each([
		"docs/my file.md",
		"dir/a.ts,docs/my file.md",
		"`dir/a.ts`, `docs/my file.md`",
	])("takes a path holding a space as one path: paths %s (#4050)", (paths) => {
		setUp();
		onTicket(Tier);
		passes(buildReplay()(paths));
	});

	it("judges a comma-separated entry holding a space whole though its words name changed paths (#4050)", () => {
		setUp();
		onTicket(Tier);
		refused(
			buildReplay()("dir/a.ts,docs/my file.md,dir a.ts"),
			'less any of "dir a.ts" it names',
		);
	});

	it("names an entry holding a space whole where no word of it changed (#4050)", () => {
		setUp();
		onTicket(Tier);
		refused(
			buildReplay()("dir/a.ts,docs/no file.md"),
			'whose paths hold "docs/no file.md", no path changed',
		);
	});

	it.each([
		"- Fixed: a leak",
		"- **FIXED**: a leak",
		"* FIXED: a leak",
		"1. FIXED: a leak",
		"- Fix: a leak",
		"- Fixes: a leak",
		"- TICKET #12: a leak",
		"- Ticket #12: a leak",
		"- Fixing: a leak",
		"- TICKETING: a leak",
		"- Logged: a leak",
	])("refuses the disposition line %s (#3907)", (line) => {
		setUp();
		onTicket(Tier);
		refused(
			`${Head}, paths a.ts\n${line} (Focus)`,
			"1 disposition line not spelt - FIXED, - TICKETED or - LOGGED, so they count 0. Correct it: write the record with each line spelt",
		);
	});

	it("refuses a tier in no known word in the comment, a record under it or none (#3907)", () => {
		setUp();
		onTicket();
		refused("**Review tier:** mission critical", "a tier in no known word");
		refused(
			`**Review tier:** mission critical\n${Head}, paths a.ts`,
			"**Review tier:** mission critical",
		);
	});

	it("passes a tier or record only named: in backticks, in a fence, in a quote, in a quoted line (#3907)", () => {
		setUp();
		onTicket(Tier);
		passes(
			`\`**Review tier:** mission critical\` and "**Review tier:** nope" name the form.\n\`\`\`\n${Head} (queued)\n\`\`\`\n> ${Head} (queued)`,
		);
	});

	it("fails open with a note where the ticket's comments cannot be read, the second-post check then stopping the close", () => {
		setUp();
		put("comments-fail", "");
		const r = run(DECISION, closing(`${Head} (queued)`));
		expect(r.stdout).toContain("review record check skipped");
		expect(r.status).toBe(1);
		fs.rmSync(state("comments-fail"));
		expect(posted()).toBe(0);
	});

	it("adds no comments read for a close that names no record, beside the second-post check's and the named gates'", () => {
		setUp();
		expect(run(DECISION).status).toBe(0);
		expect(readCalls().filter((c) => c.includes("/comments"))).toHaveLength(2);
	});
});
