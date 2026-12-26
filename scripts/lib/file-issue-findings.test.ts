// @vitest-environment node

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { NEW } from "./file-issue-gh-fake.ts";
import { fileIssueKit, TRACKER } from "./file-issue-testkit.ts";
import { closeEventsOf, type Store, showSightings } from "./findings-log.mts";
import { buildEntry, buildRegister } from "./rulings-testkit.ts";
import { trackAreaFiles } from "./title-area-testkit.ts";

type CloseReason = Parameters<typeof closeEventsOf>[1]["reason"];

const kit = fileIssueKit();
const { sb, at, setUp, readGhCalls, readCreates, readBodySeen, findings } = kit;

const NOW = Date.parse("2026-11-13T09:00:00.000Z");
const DAY = 86_400_000;
const SESSION = "0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0";
const SHELL = "scripts/lib/shell-parse.js";
const GUARD = "scripts/guard-branch-publish.js";

beforeEach(() => {
	trackAreaFiles(sb.repo);
	setUp();
});

type Print = [string, string, string];

const finding = (
	print: Print | null,
	{
		title = "shell-parse drops a cwd",
		origin = "found-in-passing",
		extra = [] as string[],
	} = {},
) => [
	"--title",
	title,
	"--label",
	"takes:implement",
	"--parent",
	"528",
	"--body-file",
	"-",
	"--origin",
	origin,
	"--no-fault",
	...(print === null
		? []
		: [
				"--fingerprint-file",
				print[0],
				"--fingerprint-check",
				print[1],
				"--fingerprint-kind",
				print[2],
			]),
	...extra,
];

const log = (
	print: Print,
	{
		daysAgo = 0,
		title = "shell-parse drops a cwd",
		stdin = "The cwd is lost.\n",
		session = randomUUID(),
		ports = {} as NonNullable<Parameters<typeof kit.core>[1]>["ports"],
	} = {},
) =>
	kit.core(finding(print, { title }), {
		stdin,
		sessionId: session,
		ports: { now: () => NOW - daysAgo * DAY, ...ports },
	});

const close = (
	body: string,
	ticket: number,
	reason: CloseReason,
	{ daysAgo, notAClass = false }: { daysAgo: number; notAClass?: boolean },
) =>
	findings.store.transact(NOW, (_events, append) => {
		for (const e of closeEventsOf(body, {
			ticket,
			reason,
			time: new Date(NOW - daysAgo * DAY).toISOString(),
			notAClass,
		}))
			append(e);
	});

const comments = () =>
	fs.existsSync(at("comments")) ? fs.readFileSync(at("comments"), "utf8") : "";

const DROPS: Print = [SHELL, "readCwd", "defect"];

describe("logging a finding", () => {
	it("appends a sighting and creates no issue, with GitHub unreachable", () => {
		const r = kit.core(finding(DROPS), {
			ports: {
				gh: () => {
					throw new Error("HTTP 502: Bad Gateway");
				},
			},
		});
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			"Logged: `scripts/lib/shell-parse.js read-cwd defect` — sighting 1 in 28 days (promotes at 3); subsystem `shell-parse`. No ticket filed.",
		);
		expect(readGhCalls()).toEqual([]);
	});

	it("names the fingerprints already logged against the same file, with counts", () => {
		log([SHELL, "heredoc", "parser-corner"]);
		log([SHELL, "heredoc", "parser-corner"]);
		log([GUARD, "-", "wording"]);
		const r = log(DROPS);
		expect(r.stdout).toContain(
			"Already logged against scripts/lib/shell-parse.js; where one is the same problem, run this command again with its check name, and this sighting moves to it:\n  `scripts/lib/shell-parse.js heredoc parser-corner` — 2, latest titled: shell-parse drops a cwd\n",
		);
		expect(r.stdout).not.toContain("guard-branch-publish");
	});

	it("normalises the check as a code word, so its dress does not split a fingerprint", () => {
		log([SHELL, "readCwd.test.ts", "defect"]);
		log([SHELL, "guard-read-cwd.js", "defect"]);
		const r = log([SHELL, "READ-CWD", "defect"]);
		expect(r.stdout).toContain(
			"Promoted: #561 — promoted `scripts/lib/shell-parse.js read-cwd defect` on sighting 3.",
		);
	});

	it("names a guard file as its own subsystem, by its stem (#8166)", () => {
		const r = log([GUARD, "-", "wording"]);
		expect(r.stdout).toContain("subsystem `branch-publish`.");
	});

	it("names a SKILL.md by its skill's folder, so two skills are two subsystems (#8520; positive pair: raises one class ticket on the fifth distinct fingerprint in a subsystem)", () => {
		const own = log([".claude/skills/retro-sweep/SKILL.md", "-", "wording"]);
		expect(own.stdout).toContain("subsystem `retro-sweep`.");
		const vendored = log([".agents/skills/tdd/SKILL.md", "-", "wording"]);
		expect(vendored.stdout).toContain("subsystem `tdd`.");
	});

	it("names a file under no subsystem pattern as its own subsystem, by its stem", () => {
		const r = log(["scripts/hook-escape.js", "-", "tidy"]);
		expect(r.stdout).toContain("subsystem `hook-escape`");
	});

	it.each([
		[
			["scripts/lib/nope.js", "-", "defect"],
			"is not a file this checkout tracks",
		],
		[
			[SHELL, "-", "vibes"],
			"--fingerprint-kind 'vibes' is not a kind: one of defect, parser-corner, bookkeeping, cost, wording, tidy, host",
		],
		[["host", "-", "defect"], "--fingerprint-file host is for kind host only"],
	])("refuses the fingerprint %j", (print, said) => {
		const r = log(print as [string, string, string]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(said);
		expect(r.stderr).toContain("Nothing logged.");
	});

	it("takes host as the file for kind host", () => {
		expect(log(["host", "-", "host"]).status).toBe(0);
	});

	it("turns spaces in a check into dashes, so the key reads back (#8129)", () => {
		const r = log([SHELL, "whole set read", "defect"]);
		expect(r.stdout).toContain(
			"`scripts/lib/shell-parse.js whole-set-read defect`",
		);
	});

	it("refuses a logged finding with no takes: label, as a filing is (#8129)", () => {
		const argv = finding(DROPS, { extra: ["--label", "bug"] }).filter(
			(t, k, all) =>
				t !== "takes:implement" && all[k + 1] !== "takes:implement",
		);
		const r = kit.core(argv, { stdin: "The cwd is lost.\n" });
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("Nothing logged.");
		expect(findings.events).toHaveLength(0);
	});

	it("refuses a fingerprint missing a flag, naming it", () => {
		const r = kit.core([
			...finding(null),
			"--fingerprint-file",
			SHELL,
			"--fingerprint-kind",
			"defect",
		]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("--fingerprint-check is missing");
	});

	it("still asks for --fault-signature or --no-fault", () => {
		const r = kit.core(
			finding(DROPS).filter((a) => a !== "--no-fault"),
			{ bare: true },
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			"give exactly one of --fault-signature <file> or --no-fault",
		);
	});
});

describe("routing at filing", () => {
	it("refuses a finding with neither --severe nor a fingerprint, naming both fixes", () => {
		for (const origin of ["found-in-passing", "code-review"]) {
			const r = kit.core(finding(null, { origin }));
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("--fingerprint-file <file>");
			expect(r.stderr).toContain("--severe reached|fails-open|red-main");
		}
		expect(readCreates()).toEqual([]);
	});

	it("files a non-finding origin as a ticket, as before", () => {
		const r = kit.core(finding(null, { origin: "follow-up" }));
		expect(r.status).toBe(0);
		expect(readCreates()).toHaveLength(1);
	});

	it("refuses --severe or a fingerprint on a non-finding origin, and both on a finding", () => {
		const off = kit.core(finding(DROPS, { origin: "follow-up" }));
		expect(off.status).toBe(2);
		expect(off.stderr).toContain("route a finding");
		const both = kit.core(finding(DROPS, { extra: ["--severe", "red-main"] }));
		expect(both.status).toBe(2);
		expect(both.stderr).toContain("give --severe or a fingerprint, not both");
		expect(readCreates()).toEqual([]);
	});
});

describe("a severe finding", () => {
	const severe = (cls: string, stdin: string, ports = {}) =>
		kit.core(finding(null, { extra: ["--severe", cls] }), { stdin, ports });

	it("refuses --severe without its evidence line, and an unknown class", () => {
		expect(severe("reached", "No line.\n").stderr).toContain(
			"--severe reached needs its evidence: a body line `**Reached by:**`",
		);
		expect(severe("fails-open", "No line.\n").stderr).toContain(
			"a body line `**Fails open:**` naming the guard and the input it let through",
		);
		expect(severe("red-main", "No line.\n").stderr).toContain(
			"a body line `**Red main:**` naming the failing check and the `main` sha",
		);
		expect(severe("loud", "No line.\n").stderr).toContain(
			"--severe 'loud' is not a class",
		);
		expect(readCreates()).toEqual([]);
	});

	it("files fails-open and red-main with their lines as tickets", () => {
		expect(
			severe("fails-open", "**Fails open:** guard-x lets `rm -rf /` through\n")
				.status,
		).toBe(0);
		expect(
			severe("red-main", "**Red main:** typecheck at abc1234\n").status,
		).toBe(0);
		expect(readCreates()).toHaveLength(2);
		expect(readCreates()[0]).toContain("--label origin:found-in-passing");
	});

	it("files reached only where the session's transcript bears the line out (#7140)", () => {
		const stdin = `The corner.\n\n**Reached by:** \`git -C ../x status\` in session ${SESSION}\n`;
		const refused = severe("reached", stdin, {
			readSession: () => ({ commands: ["git status"], edited: [] }),
		});
		expect(refused.status).toBe(2);
		expect(refused.stderr).toContain("typed no Bash command");
		expect(readCreates()).toEqual([]);
		const filed = severe("reached", stdin, {
			readSession: (s: string) =>
				s === SESSION ? { commands: ["git -C ../x status"], edited: [] } : null,
		});
		expect(filed.status).toBe(0);
		expect(readCreates()).toHaveLength(1);
	});
});

describe("instance promotion", () => {
	it("tickets the third sighting in the window, carrying every sighting", () => {
		log(DROPS, { daysAgo: 30, title: "too old to count" });
		log(DROPS, { daysAgo: 20, title: "first wording" });
		log(DROPS, { daysAgo: 2, title: "second wording" });
		expect(readCreates()).toEqual([]);
		const r = log(DROPS, { title: "third wording", stdin: "Third body.\n" });
		expect(r.stdout).toContain(
			`Promoted: #${NEW} — promoted \`scripts/lib/shell-parse.js read-cwd defect\` on sighting 3.`,
		);
		const [create] = readCreates();
		expect(create).toContain("--title third wording");
		expect(create).toContain(
			"--label takes:implement --label origin:findings-log-script",
		);
		expect(create).not.toContain("origin:found-in-passing");
		const body = readBodySeen();
		expect(body).toMatch(/^Third body\.\n/);
		expect(body).toContain(
			"**Fingerprint:** `scripts/lib/shell-parse.js read-cwd defect`",
		);
		expect(body).toContain("first wording");
		expect(body).toContain("under #528");
		expect(body).not.toContain("too old to count");
		expect(body).toContain("Standalone: promoted by the findings log");
	});

	it("posts a sighting of a fingerprint with an open ticket on it, and files no second", () => {
		for (let i = 0; i < 3; i++) log(DROPS);
		const r = log(DROPS, { title: "fourth wording" });
		expect(r.stdout).toContain(
			`Posted on #${NEW}, the open ticket for this fingerprint`,
		);
		expect(comments()).toMatch(
			new RegExp(`^${NEW}\\n\\*\\*Sighting:\\*\\* fourth wording`),
		);
		expect(readCreates()).toHaveLength(1);
	});

	it("never promotes a parser corner by count or by cluster", () => {
		for (let i = 0; i < 4; i++) log([SHELL, "heredoc", "parser-corner"]);
		for (const c of ["a", "b", "c", "d", "e"]) log([SHELL, c, "parser-corner"]);
		expect(readCreates()).toEqual([]);
	});

	it("leaves promotion to the digest when the lock is busy, the sighting still logged", () => {
		log(DROPS);
		log(DROPS);
		const busy: Store = {
			read: findings.store.read,
			transact: (now, fn) =>
				findings.store.transact(now, (e, a) => fn(e, a, false)),
		};
		const r = kit.core(finding(DROPS), {
			ports: { now: () => NOW, findings: () => busy },
		});
		expect(r.stdout).toContain("sighting 3");
		expect(r.stdout).toContain("lock was busy, so promotion was not checked");
		expect(readCreates()).toEqual([]);
	});

	it("says the promotion is due where the create fails, the sighting logged", () => {
		log(DROPS);
		log(DROPS);
		fs.writeFileSync(at("create-silent"), "");
		const r = log(DROPS);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("sighting 3");
		expect(r.stdout).toContain(
			"Due: promoted `scripts/lib/shell-parse.js read-cwd defect`",
		);
		expect(r.stdout).toContain("findings-log.mts digest makes it");
	});
});

describe("a promotion in two phases, checked as a filing (#8146)", () => {
	const Key = "scripts/lib/shell-parse.js read-cwd defect";
	const intent = (minutesAgo: number) =>
		findings.store.transact(NOW, (_events, append) =>
			append({
				type: "promoting",
				on: "fingerprint",
				fingerprint: Key,
				token: "t-1",
				time: new Date(NOW - minutesAgo * 60_000).toISOString(),
			}),
		);

	it("files no second ticket while another session's promotion is in flight", () => {
		log(DROPS);
		log(DROPS);
		intent(1);
		const r = log(DROPS);
		expect(r.stdout).toContain("Another session is promoting");
		expect(readCreates()).toEqual([]);
	});

	it("takes over an intent left past its 30 minutes", () => {
		log(DROPS);
		log(DROPS);
		intent(31);
		expect(log(DROPS).stdout).toContain(`Promoted: #${NEW}`);
	});

	it("records the create as promoted under its intent's token", () => {
		for (let i = 0; i < 3; i++) log(DROPS);
		const [claimed] = findings.events.filter((e) => e.type === "promoting");
		const [made] = findings.events.filter((e) => e.type === "promoted");
		expect(claimed && "token" in claimed && claimed.token).toBeTruthy();
		expect(made && "token" in made && made.token).toBe(
			claimed && "token" in claimed && claimed.token,
		);
	});

	it("logs nothing where the sighting that makes the ticket carries a label the tracker lacks", () => {
		log(DROPS);
		log(DROPS);
		const r = kit.core(finding(DROPS, { extra: ["--label", "kind:nope"] }), {
			stdin: "The cwd is lost.\n",
			ports: { now: () => NOW },
		});
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("meets a filed ticket's checks first");
		expect(r.stderr).toContain("kind:nope is not a label");
		expect(findings.events.filter((e) => e.type === "sighting")).toHaveLength(
			2,
		);
		expect(readCreates()).toEqual([]);
	});

	it("logs the sighting that makes the ticket, and files none, where the tracker's label list cannot be read", () => {
		log(DROPS);
		log(DROPS);
		fs.rmSync(at("api/repos_acme_widgets_labels"));
		const r = log(DROPS);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("could not read");
		expect(r.stdout).toContain("The sighting is logged");
		expect(findings.events.filter((e) => e.type === "sighting")).toHaveLength(
			3,
		);
		expect(readCreates()).toEqual([]);
	});

	it("lists open issues with a similar title in the promoted body", () => {
		kit.serveIssues(TRACKER);
		const title = "Generate the sitemap and robots file";
		for (let i = 0; i < 3; i++) log(DROPS, { title });
		expect(readBodySeen()).toContain(
			"## Similar open issues\n\nOpen titles near this one",
		);
		expect(readBodySeen()).toContain(
			"- #1 — Generate the sitemap and robots file",
		);
	});
});

describe("after a close", () => {
	const Printed =
		"**Fingerprint:** `scripts/lib/shell-parse.js read-cwd defect`";

	it("promotes the first sighting after a completed close at once, as a regression", () => {
		log(DROPS, { daysAgo: 60 });
		close(Printed, 77, "completed", { daysAgo: 50 });
		const r = log(DROPS, { title: "back again" });
		expect(r.stdout).toContain("regression of #77 promoted");
		expect(readCreates()[0]).toContain("--title Regression of #77: back again");
		expect(readBodySeen()).toContain(
			"#77 closed this fingerprint as completed",
		);
		expect(readBodySeen()).toContain("## Recurrence checks");
		expect(readBodySeen()).toContain("A FAULT BELIEVED FIXED MAY BE BACK");
	});

	it("logs a session's same title again once its fingerprint has closed (#8325)", () => {
		const session = "5e551011-0000-4000-8000-000000000003";
		log(DROPS, { daysAgo: 10, session });
		close(Printed, 77, "completed", { daysAgo: 5 });
		expect(log(DROPS, { session }).stdout).toContain(
			"regression of #77 promoted",
		);
	});

	it("counts three fresh sightings after a not-planned close", () => {
		log(DROPS, { daysAgo: 10 });
		log(DROPS, { daysAgo: 9 });
		close(Printed, 77, "not-planned", { daysAgo: 8 });
		log(DROPS, { daysAgo: 2 });
		log(DROPS, { daysAgo: 1 });
		expect(readCreates()).toEqual([]);
		expect(log(DROPS).stdout).toContain("on sighting 3");
		expect(readCreates()).toHaveLength(1);
	});
});

describe("cluster promotion", () => {
	const five = ["a", "b", "c", "d", "e"];

	it("raises one class ticket on the fifth distinct fingerprint in a subsystem", () => {
		for (const c of five.slice(0, 4)) log([SHELL, c, "defect"]);
		log([SHELL, "x", "parser-corner"]);
		expect(readCreates()).toEqual([]);
		const r = log([SHELL, "e", "defect"]);
		expect(r.stdout).toContain(
			"class ticket for `shell-parse` (5 fingerprints)",
		);
		const [create] = readCreates();
		expect(create).toContain(
			"--title Redesign or guard `shell-parse`: 5 distinct findings in 28 days",
		);
		expect(create).toContain(
			"--label takes:wayfinder --label kind:ticket --label origin:findings-log-script",
		);
		expect(readBodySeen()).toContain("**Subsystem:** `shell-parse`");
		expect(readBodySeen()).toContain(
			"- **Fingerprint:** `scripts/lib/shell-parse.js e defect`",
		);
		expect(readBodySeen()).not.toContain("parser-corner");
	});

	it("never raises a class ticket from findings that name no file, and still promotes one on its third sighting (#8597; positive pair: raises one class ticket on the fifth distinct fingerprint)", () => {
		for (const c of five) log(["host", c, "host"]);
		expect(readCreates()).toEqual([]);
		log(["host", "a", "host"]);
		const r = log(["host", "a", "host"]);
		expect(r.stdout).toContain("Promoted: #");
		expect(readCreates()).toHaveLength(1);
		expect(readBodySeen()).toContain("**Fingerprint:** `host a host`");
	});

	it("files its class ticket declaring the sightings' keys and files, for the keyed rulings read (#8152; positive pair: raises one class ticket on the fifth distinct fingerprint)", () => {
		const register = buildRegister(
			[
				buildEntry("R1", { keys: ["tracker"] }),
				buildEntry("R2", { keys: ["sessions"] }),
				buildEntry("R3", { governs: [SHELL] }),
			],
			{ tracker: [], sessions: [] },
		);
		const ruled = {
			stdin: "The cwd is lost.\n\nKeys: tracker\nRulings: R1, R3\n",
			ports: { readRulings: () => register },
		};
		for (const c of five.slice(0, 4)) log([SHELL, c, "defect"], ruled);
		expect(readCreates()).toEqual([]);
		const r = log([SHELL, "e", "defect"], ruled);
		expect(r.stdout).toContain("Promoted: #");
		expect(readCreates()).toHaveLength(1);
		const body = readBodySeen();
		expect(body).toContain("Keys: tracker\n");
		expect(body).toContain(`Paths: ${SHELL}\n`);
		expect(body).not.toMatch(/^Rulings:/m);
	});

	it("posts every sighting in the subsystem on the open class ticket instead of counting it", () => {
		for (const c of five) log([SHELL, c, "defect"]);
		log([SHELL, "a", "defect"]);
		const r = log([SHELL, "a", "defect"]);
		expect(r.stdout).toContain(
			`Posted on #${NEW}, the open class ticket for \`shell-parse\``,
		);
		expect(readCreates()).toHaveLength(1);
	});

	it("never counts a sighting posted on the open class ticket toward its own promotion (#8129)", () => {
		for (const c of five) log([SHELL, c, "defect"], { daysAgo: 6 });
		for (const _ of [1, 2, 3]) log([SHELL, "f", "defect"], { daysAgo: 5 });
		close(readBodySeen(), NEW, "not-planned", { daysAgo: 4 });
		const r = log([SHELL, "f", "defect"]);
		expect(r.stdout).toContain("sighting 1 in 28 days");
		expect(readCreates()).toHaveLength(1);
	});

	it("keeps each member's count when the class ticket closes as not a class (#8166)", () => {
		for (const c of five) log([SHELL, c, "defect"], { daysAgo: 5 });
		close(readBodySeen(), NEW, "not-planned", { daysAgo: 4, notAClass: true });
		const r = log([SHELL, "a", "defect"]);
		expect(r.stdout).toContain("sighting 2 in 28 days");
	});

	it("releases the subsystem's fingerprints when the class ticket closes", () => {
		for (const c of five) log([SHELL, c, "defect"], { daysAgo: 5 });
		close(readBodySeen(), NEW, "not-planned", { daysAgo: 4 });
		const r = log([SHELL, "a", "defect"]);
		expect(r.stdout).toContain("sighting 1 in 28 days");
		expect(readCreates()).toHaveLength(1);
	});
});

describe("one session's repeats count once (#8325)", () => {
	const Me = "5e551011-0000-4000-8000-000000000001";
	const You = "5e551011-0000-4000-8000-000000000002";
	const A: Print = [SHELL, "a", "defect"];
	const B: Print = [SHELL, "b", "defect"];
	const counted = (print: Print) =>
		showSightings(findings.events, print.join(" ")).match(
			/(\d+) counted toward promotion/,
		)?.[1];

	it("moves a session's sighting to the check it logs the same title under next", () => {
		log(A, { session: Me, daysAgo: 1 });
		log(B, { session: Me });
		expect([counted(A), counted(B)]).toEqual(["0", "1"]);
	});

	it("keeps each session's own sighting of the same title", () => {
		log(A, { session: Me, daysAgo: 1 });
		log(A, { session: You, daysAgo: 1 });
		log(B, { session: Me });
		expect([counted(A), counted(B)]).toEqual(["1", "1"]);
	});

	it("keeps both of one session's different titles on one file", () => {
		log(A, { session: Me, title: "first problem" });
		log(A, { session: Me, title: "second problem" });
		expect(counted(A)).toBe("2");
	});

	it("appends and posts nothing where the session logs the same fingerprint and title again", () => {
		for (let i = 0; i < 3; i++) log(DROPS);
		log(DROPS, { session: Me, title: "fourth wording" });
		const r = log(DROPS, { session: Me, title: "fourth wording" });
		expect(r.stdout).toContain("Already logged: this session logged");
		expect(findings.events.filter((e) => e.type === "sighting")).toHaveLength(
			4,
		);
		expect(comments().match(/\*\*Sighting:\*\*/g)).toHaveLength(1);
	});

	it("files no class ticket where two of five check names are one session's same-title pair", () => {
		for (const c of ["a", "b", "c"]) log([SHELL, c, "defect"]);
		log([SHELL, "d", "defect"], { session: Me, title: "one problem" });
		log([SHELL, "e", "defect"], { session: Me, title: "one problem" });
		expect(readCreates()).toEqual([]);
	});

	it("names each fingerprint's latest title beside its count", () => {
		log(A, { session: Me, title: "old words", daysAgo: 2 });
		log(A, { session: You, title: "new words", daysAgo: 1 });
		expect(log(B).stdout).toContain(
			"  `scripts/lib/shell-parse.js a defect` — 2, latest titled: new words\n",
		);
	});
});

describe("sightings posted on a class ticket closed as not a class (#8325)", () => {
	const five = ["a", "b", "c", "d", "e"];
	const F: Print = [SHELL, "f", "defect"];
	const postedThenClosed = (reason: CloseReason, notAClass: boolean) => {
		for (const c of five) log([SHELL, c, "defect"], { daysAgo: 6 });
		log(F, { daysAgo: 5 });
		close(readBodySeen(), NEW, reason, { daysAgo: 4, notAClass });
		return showSightings(findings.events, F.join(" "));
	};

	it("counts them toward their own fingerprints", () => {
		expect(postedThenClosed("not-planned", true)).toContain(
			"1 sighting in 28 days, 1 counted",
		);
	});

	it("leaves them uncounted after a completed close", () => {
		expect(postedThenClosed("completed", false)).toContain(
			"1 sighting in 28 days, 0 counted",
		);
	});
});
