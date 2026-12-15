// @vitest-environment node
// #7725

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { buildListedRow } from "./lib/agents-stop-fake.ts";
import {
	buildArbiterCli,
	buildSeededRepo,
	buildSeedRepoFn,
	commitAll,
	core,
	fakeGh,
	freshSandbox,
	gitRepo,
	live,
	proc,
	readGhCallCount,
	readLockedPaths,
	registerSession,
	SCRIPT,
	store,
	writeOracle,
} from "./lib/arbiter-testkit.ts";
import { AS_ROOT } from "./lib/as-root-testkit.ts";
import { coreFile } from "./lib/core-path-testkit.ts";
import { throughFullPipe } from "./lib/full-pipe-testkit.ts";
import { defineKeyedTemplate } from "./lib/git-fixture.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { markersDir } from "./lib/marker-root.js";
import { readFresh, write as writeOracleCache } from "./lib/oracle-cache.js";
import { attributeDirty } from "./lib/own-selection.js";
import {
	buildRunIo,
	PROGRAMS,
	releaseClaimsRow,
} from "./lib/post-commit-steps.js";
import { waitUntil } from "./lib/wait-for.ts";

const sb = freshSandbox();
const { cli, readListing: out, inRepo } = buildArbiterCli(sb);
const buildOracleKey = (bin: string) =>
	JSON.stringify([bin, fs.realpathSync(sb.home)]);

describe("release-issue on an unfinished build unit, and move-issue (#4535, on #4495)", () => {
	const At = "repos/acme/widgets/issues/645";
	const Unmet = "## Acceptance criteria\n\n- [x] one\n- [ ] two\n";
	const HoldingOn =
		"**Gated on:** 368 post-change stays recorded — abandon if: the change is reverted";
	const buildUnit = ({
		state = "open",
		labels = ["kind:ticket", "takes:implement"],
		body = Unmet,
	} = {}) => ({
		kind: "issue",
		value: {
			number: 645,
			state,
			labels: labels.map((name) => ({ name })),
			body,
		},
	});
	const sliceOne = defineKeyedTemplate(({ cites }: { cites: string }) =>
		buildSeedRepoFn(
			{ "docs/b.md": "slice one\n" },
			{ message: `Do slice one (${cites})` },
		),
	);
	const claimAs = (
		sid: string,
		{
			started = true,
			cites = "Refs #645",
		}: { started?: boolean; cites?: string } = {},
	) => {
		fs.mkdirSync(path.join(sb.repo, ".claude"), { recursive: true });
		fs.writeFileSync(
			path.join(sb.repo, ".claude", "workflow-core.json"),
			JSON.stringify({ contract: 1, founder: "T", tracker: "acme/widgets" }),
		);
		registerSession(sb, sid, process.pid);
		cli(["claim-issue", "645"], { CLAUDE_CODE_SESSION_ID: sid });
		if (!started) return;
		sliceOne.instantiate(sb.repo, { cites });
		const head = execFileSync("git", ["rev-parse", "HEAD"], {
			cwd: sb.repo,
			encoding: "utf8",
		}).trim();
		store.recordCommit(head, sid);
	};
	const release = () =>
		cli(["release-issue", "645"], { CLAUDE_CODE_SESSION_ID: "alice" });

	it("refuses an open, unparked kind:ticket with an unmet criterion, naming the four exits and keeping the claim", () => {
		claimAs("alice");
		fakeGh(sb, { [At]: buildUnit() });
		const r = release();
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("refusing to release #645");
		expect(r.stderr).toContain("No ticket comment or body note moves");
		for (const exit of [
			"scripts/park-blocked.sh",
			"a `needs input:` park with its `**Hand-off:**` block",
			"the 300,000 tripwire",
			"the compaction backstop's hand-off",
		])
			expect(r.stderr).toContain(exit);
		expect(out(["issue-claims"])).toMatch(/^#645\talice/m);
	});

	it.each([
		["parked", buildUnit({ labels: ["kind:ticket", "parked"] })],
		["closed", buildUnit({ state: "closed" })],
		[
			"every criterion met",
			buildUnit({ body: "## Acceptance criteria\n\n- [x] one\n" }),
		],
		[
			"its open criterion waived",
			buildUnit({
				body: "## Acceptance criteria\n\n- [ ] two **waived:** out of scope\n",
			}),
		],
		["not a kind:ticket", buildUnit({ labels: ["kind:brief"] })],
		[
			"held by its `**Gated until:**` line (#4991)",
			buildUnit({
				body: `${Unmet}\n**Gated until:** 2999-01-01 — data accrues\n`,
			}),
		],
		[
			"held by its `**Gated on:**` line (#4991)",
			buildUnit({ body: `${Unmet}\n${HoldingOn}\n` }),
		],
	])("releases where the issue is %s", (_, answer) => {
		claimAs("alice");
		fakeGh(sb, { [At]: answer });
		const r = release();
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/Released the claim on #645/);
	});

	it.each([
		[
			"a lapsed `**Gated until:**` line",
			"**Gated until:** 2000-01-01 — data accrued",
		],
		[
			"a malformed `**Gated on:**` line",
			"**Gated on:** 368 post-change stays recorded",
		],
		[
			"both gate lines, which gate nothing",
			`**Gated until:** 2999-01-01 — data accrues\n${HoldingOn}`,
		],
	])("still refuses where the unit carries only %s (#4991)", (_, gate) => {
		claimAs("alice");
		fakeGh(sb, { [At]: buildUnit({ body: `${Unmet}\n${gate}\n` }) });
		const r = release();
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("refusing to release #645");
	});

	it("releases the claim park-blocked.sh's record names, reading nothing", () => {
		claimAs("alice");
		fakeGh(sb, { [At]: buildUnit() });
		fs.mkdirSync(markersDir(sb.repo), { recursive: true });
		fs.writeFileSync(
			path.join(markersDir(sb.repo), ".parked-blocked-alice"),
			JSON.stringify({ outcome: "blocked", issue: 645, session: "alice" }),
		);
		const r = release();
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/Released the claim on #645/);
		expect(readGhCallCount(sb)).toBe(0);
	});

	it("releases a unit no commit of this session cites, as a bundle's unstarted member, reading nothing", () => {
		claimAs("alice", { started: false });
		fakeGh(sb, { [At]: buildUnit() });
		const r = release();
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/Released the claim on #645/);
		expect(readGhCallCount(sb)).toBe(0);
	});

	it("releases a unit only another repo's issue of that number cites as started", () => {
		claimAs("alice", { cites: "Refs mantahostels#645" });
		fakeGh(sb, { [At]: buildUnit() });
		const r = release();
		expect(r.status).toBe(0);
		expect(readGhCallCount(sb)).toBe(0);
	});

	it("fails open where the issue will not read, saying the check went unrun", () => {
		claimAs("alice");
		const r = release();
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/Released the claim on #645/);
		expect(r.stderr).toContain("went unchecked");
	});

	it("moves the claim to a running session, the gate aside", () => {
		claimAs("alice");
		registerSession(sb, "copy", process.pid);
		fakeGh(sb, { [At]: buildUnit() });
		const r = cli(["move-issue", "645", "copy"], {
			CLAUDE_CODE_SESSION_ID: "alice",
		});
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("Moved the claim on #645 to session copy.");
		expect(out(["issue-claims"])).toMatch(/^#645\tcopy/m);
		expect(out(["issue-claims"])).not.toMatch(/alice/);
		expect(readGhCallCount(sb)).toBe(0);
	});

	it("refuses to move a started unit's claim to a session not running, keeping it", () => {
		claimAs("alice");
		fakeGh(sb, { [At]: buildUnit() });
		const r = cli(["move-issue", "645", "nobody"], {
			CLAUDE_CODE_SESSION_ID: "alice",
		});
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("session nobody is not running");
		expect(r.stderr).toContain("refusing to release #645");
		expect(out(["issue-claims"])).toMatch(/^#645\talice/m);
	});

	it("moves a gated unit's claim to a session not running (#4991)", () => {
		claimAs("alice");
		fakeGh(sb, { [At]: buildUnit({ body: `${Unmet}\n${HoldingOn}\n` }) });
		const r = cli(["move-issue", "645", "nobody"], {
			CLAUDE_CODE_SESSION_ID: "alice",
		});
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("Moved the claim on #645 to session nobody.");
		expect(out(["issue-claims"])).not.toMatch(/alice/);
	});

	it("moves nothing where this session holds no claim", () => {
		registerSession(sb, "alice", process.pid);
		const r = cli(["move-issue", "645", "copy"], {
			CLAUDE_CODE_SESSION_ID: "alice",
		});
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("No claim of this session's on #645.");
		expect(out(["issue-claims"])).toBe("No issues are claimed.\n");
	});
});

describe("claim-issue / release-issue — the selection claim (mantahostels#645)", () => {
	it("records the claim against the session in the environment", () => {
		registerSession(sb, "alice", process.pid);
		const r = cli(["claim-issue", "645"], { CLAUDE_CODE_SESSION_ID: "alice" });
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/Recorded #645 as claimed by session alice/);
		expect(out(["issue-claims"])).toMatch(/^#645\talice\tsince /m);
	});

	it("takes no session id from argv, so nobody claims for someone else", () => {
		registerSession(sb, "alice", process.pid);
		const r = cli(["claim-issue", "645", "bob"], {
			CLAUDE_CODE_SESSION_ID: "alice",
		});
		expect(r.status).toBe(2);
		expect(out(["issue-claims"])).not.toMatch(/alice|bob/);
		cli(["claim-issue", "645"], { CLAUDE_CODE_SESSION_ID: "alice" });
		expect(out(["issue-claims"])).toMatch(/alice/);
	});

	it("exits 0 with no session id, since an unrecorded claim only fails open", () => {
		const r = cli(["claim-issue", "645"], { CLAUDE_CODE_SESSION_ID: "" });
		expect(r.status).toBe(0);
		expect(r.stderr).toMatch(/stays selectable/);
	});

	it("exits 2 on an argument that is not an issue number", () => {
		registerSession(sb, "alice", process.pid);
		const r = cli(["claim-issue", "nonsense"], {
			CLAUDE_CODE_SESSION_ID: "alice",
		});
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(/is not an issue number/);
	});

	it("releases the claim it recorded", () => {
		registerSession(sb, "alice", process.pid);
		cli(["claim-issue", "645"], { CLAUDE_CODE_SESSION_ID: "alice" });
		const r = cli(["release-issue", "645"], {
			CLAUDE_CODE_SESSION_ID: "alice",
		});
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/Released the claim on #645/);
		expect(out(["issue-claims"])).toBe("No issues are claimed.\n");
	});

	it("says there was nothing of its own to release", () => {
		registerSession(sb, "alice", process.pid);
		registerSession(sb, "bob", process.pid);
		cli(["claim-issue", "645"], { CLAUDE_CODE_SESSION_ID: "bob" });
		const r = cli(["release-issue", "645"], {
			CLAUDE_CODE_SESSION_ID: "alice",
		});
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/No claim of this session's on #645/);
		expect(out(["issue-claims"])).toMatch(/bob/);
	});

	it("never says 'No issues are claimed' about a store it could not read (mantahostels#174)", () => {
		if (AS_ROOT) return;
		fs.mkdirSync(store.paths.issueClaimsDir(), { recursive: true });
		fs.chmodSync(store.paths.issueClaimsDir(), 0o000);
		try {
			const r = cli(["issue-claims"]);
			expect(r.status).toBe(1);
			expect(r.stderr).toMatch(/unknown — not nothing/);
		} finally {
			fs.chmodSync(store.paths.issueClaimsDir(), 0o755);
		}
	});

	it("names both subcommands in the usage", () => {
		const usage = cli([]).stderr;
		expect(usage).toContain("session-arbiter.js claim-issue <issue-number>\n");
		expect(usage).toContain(
			"session-arbiter.js release-issue <issue-number>\n",
		);
	});

	it("warns and exits 1 on a corrupt record, but still prints what it could read (mantahostels#1186)", () => {
		cli(["claim-issue", "645"], { CLAUDE_CODE_SESSION_ID: "alice" });
		fs.writeFileSync(
			path.join(store.paths.issueClaimsDir(), "bogus.json"),
			"not json",
		);
		const r = cli(["issue-claims"]);
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/1 issue-claim record could not be read/);
		expect(r.stdout).toMatch(/#645\talice\tsince /);
	});

	const pruneBin = () => path.join(sb.dir, "prunebin", "claude");
	const fakePrune = (ids: string[] | null) => {
		writeOracle(
			pruneBin(),
			ids?.map((sessionId) => buildListedRow({ sessionId })) ?? null,
		);
		return { CLAUDE_CODE_SESSION_ID: "sweeper", WFC_CLAUDE_BIN: pruneBin() };
	};

	const aged = () => {
		registerSession(sb, "bob", process.pid, { procStart: "999999999" });
		cli(["claim-issue", "645"], { CLAUDE_CODE_SESSION_ID: "bob" });
		const f = path.join(store.paths.issueClaimsDir(), "645-bob.json");
		const t = (Date.now() - 8 * 24 * 60 * 60 * 1000) / 1000;
		fs.utimesSync(f, t, t);
		return f;
	};

	it("sweeps a finished session's stale claim at prune-markers", () => {
		const f = aged();
		expect(cli(["prune-markers"], fakePrune(["sweeper"])).status).toBe(0);
		expect(fs.existsSync(f)).toBe(false);
	});

	it("spares that claim where the agents oracle still lists its session (mantahostels#704)", () => {
		const f = aged();
		expect(cli(["prune-markers"], fakePrune(["sweeper", "bob"])).status).toBe(
			0,
		);
		expect(fs.existsSync(f)).toBe(true);
	});

	it("sweeps nothing at all where the agents oracle will not answer (mantahostels#704)", () => {
		const f = aged();
		expect(cli(["prune-markers"], fakePrune(null)).status).toBe(0);
		expect(fs.existsSync(f)).toBe(true);
	});

	it("sweeps when the oracle does not list the sweeping session (mantahostels#710)", () => {
		const f = aged();
		expect(cli(["prune-markers"], fakePrune(["someone-else"])).status).toBe(0);
		expect(fs.existsSync(f)).toBe(false);
	});

	it("still spares a live claim on a list that omits the sweeper", () => {
		const f = aged();
		expect(
			cli(["prune-markers"], fakePrune(["someone-else", "bob"])).status,
		).toBe(0);
		expect(fs.existsSync(f)).toBe(true);
	});

	it("spares the sweeping session's own aged claim (mantahostels#710)", () => {
		registerSession(sb, "sweeper", process.pid, { procStart: "999999999" });
		cli(["claim-issue", "710"], { CLAUDE_CODE_SESSION_ID: "sweeper" });
		const f = path.join(store.paths.issueClaimsDir(), "710-sweeper.json");
		const t = (Date.now() - 8 * 24 * 60 * 60 * 1000) / 1000;
		fs.utimesSync(f, t, t);
		aged();
		expect(cli(["prune-markers"], fakePrune(["someone-else"])).status).toBe(0);
		expect(fs.existsSync(f)).toBe(true);
	});

	it("spares the starting session --spare names, run as no session (#4706)", () => {
		registerSession(sb, "sweeper", process.pid, { procStart: "999999999" });
		cli(["claim-issue", "710"], { CLAUDE_CODE_SESSION_ID: "sweeper" });
		const f = path.join(store.paths.issueClaimsDir(), "710-sweeper.json");
		const t = (Date.now() - 8 * 24 * 60 * 60 * 1000) / 1000;
		fs.utimesSync(f, t, t);
		const other = aged();
		const env = { ...fakePrune(["someone-else"]), CLAUDE_CODE_SESSION_ID: "" };
		expect(cli(["prune-markers", "--spare", "sweeper"], env).status).toBe(0);
		expect(fs.existsSync(f)).toBe(true);
		expect(fs.existsSync(other)).toBe(false);
	});
});

describe("region claims — a §B entry, not the whole file", () => {
	const docMap = "docs/doc-map.md";

	const neighbourPid = process.ppid;

	const writeMap = () =>
		fs.writeFileSync(
			inRepo(docMap),
			[
				"# doc map",
				"",
				"v1.0 · 21 August 2026",
				"",
				"## Section B — figures",
				"",
				"### B1 · The first",
				"",
				"Body of the first entry.",
				"",
				"### B2 · The second",
				"",
				"Body of the second entry.",
				"",
			].join("\n"),
		);

	const writeMapWithThird = () =>
		fs.appendFileSync(
			inRepo(docMap),
			["### B3 \u00b7 The third", "", "Body of the third entry.", ""].join(
				"\n",
			),
		);

	beforeEach(writeMap);

	const check = (session: string, anchor?: string) =>
		out([
			"check",
			inRepo(docMap),
			session,
			...(anchor === undefined ? [] : [anchor]),
		]);

	const warning = (raw: string): string => {
		const { hookSpecificOutput: hso } = JSON.parse(raw);
		expect(hso.permissionDecision).toBeUndefined();
		return hso.additionalContext;
	};

	it("lets two sessions hold two different entries at once", () => {
		registerSession(sb, "alice", process.pid);
		registerSession(sb, "bob", neighbourPid);
		expect(check("alice", "Body of the first entry.")).toBe("");
		expect(check("bob", "Body of the second entry.")).toBe("");
		const held = readLockedPaths();
		expect(held).toContain(`${docMap}#B1`);
		expect(held).toContain(`${docMap}#B2`);
	});

	it("warns a second session on the SAME entry, naming the holder and the entry", () => {
		registerSession(sb, "alice", process.pid);
		registerSession(sb, "bob", neighbourPid);
		check("alice", "Body of the first entry.");
		const reason = warning(check("bob", "Body of the first entry."));
		expect(reason).toContain("alice");
		expect(reason).toContain(`${docMap}#B1`);
	});

	const straddling = "Body of the first entry.\n\n### B2 \u00b7 The second";

	const paths = () => readLockedPaths();

	it("claims BOTH regions a straddling edit touches, not the file entire (mantahostels#1685)", () => {
		registerSession(sb, "alice", process.pid);
		check("alice", straddling);
		expect(paths()).toContain(`${docMap}#B1`);
		expect(paths()).toContain(`${docMap}#B2`);
		expect(paths()).not.toContain(docMap);
	});

	it("leaves a neighbour's OTHER region claimable after a straddling edit", () => {
		writeMapWithThird();
		registerSession(sb, "alice", process.pid);
		registerSession(sb, "bob", neighbourPid);
		check("alice", straddling);
		expect(check("bob", "Body of the third entry.")).toBe("");
		expect(paths()).toContain(`${docMap}#B3`);
	});

	it("says which regions the straddling edit took, and how to release them", () => {
		registerSession(sb, "alice", process.pid);
		const json = JSON.parse(check("alice", straddling));
		const notice = json.hookSpecificOutput.additionalContext;
		expect(notice).toContain(`${docMap}#B1`);
		expect(notice).toContain(`${docMap}#B2`);
		expect(notice).toContain("release");
	});

	it("takes the free region and warns of the one a neighbour holds", () => {
		registerSession(sb, "alice", process.pid);
		registerSession(sb, "bob", neighbourPid);
		check("bob", "Body of the second entry.");
		const reason = warning(check("alice", straddling));
		expect(reason).toContain(`${docMap}#B2 is also held by session bob`);
		expect(paths()).toContain(`${docMap}#B1`);
	});

	it("never tells a straddling write to release a region a neighbour holds", () => {
		registerSession(sb, "alice", process.pid);
		registerSession(sb, "bob", neighbourPid);
		check("bob", "Body of the second entry.");
		const reason = warning(check("alice", straddling));
		expect(reason).not.toContain("Release them as soon as you are done");
		expect(reason).not.toContain(`release ${docMap}#B2`);
	});

	it("still claims the file entire when the anchor is stale", () => {
		registerSession(sb, "alice", process.pid);
		const json = JSON.parse(check("alice", "text that is not in the map"));
		expect(paths()).toContain(docMap);
		expect(json.hookSpecificOutput.additionalContext).toContain("WHOLE");
	});

	it("claims the file entire for a Write, which carries no anchor", () => {
		registerSession(sb, "alice", process.pid);
		expect(readLockedPaths()).toEqual([]);
		check("alice");
		expect(readLockedPaths()).toContain(docMap);
	});

	it("tells a Write it took the WHOLE map, and how to release it (mantahostels#2334)", () => {
		registerSession(sb, "alice", process.pid);
		const notice = JSON.parse(check("alice")).hookSpecificOutput
			.additionalContext;
		expect(notice).toContain("claims the WHOLE of");
		expect(notice).toContain(`release ${docMap}`);
		expect(notice).toContain("takes ONE region off its own anchor");
	});

	it("says the whole-file notice ONCE per session, not on every write", () => {
		registerSession(sb, "alice", process.pid);
		expect(check("alice")).toContain("claims the WHOLE of");
		expect(check("alice")).toBe("");
	});

	it("says it for the SIDECAR too, the other regioned path", () => {
		const sidecar = "docs/doc-map-classes.json";
		registerSession(sb, "alice", process.pid);
		fs.writeFileSync(inRepo(sidecar), "{}\n");
		const notice = JSON.parse(out(["check", inRepo(sidecar), "alice"]))
			.hookSpecificOutput.additionalContext;
		expect(notice).toContain(`claims the WHOLE of ${sidecar}`);
	});

	it("says nothing to a Write on an unregioned path", () => {
		registerSession(sb, "alice", process.pid);
		fs.writeFileSync(inRepo("docs/other.md"), "### B1 · x\n\nBody A.\n");
		expect(out(["check", inRepo("docs/other.md"), "alice"])).toBe("");
	});

	it("never tells a contended whole-file Write to release what it does not hold", () => {
		registerSession(sb, "alice", process.pid);
		registerSession(sb, "bob", neighbourPid);
		check("alice", "Body of the first entry.");
		const reason = warning(check("bob"));
		expect(reason).toContain("alice");
		expect(reason).not.toContain("Release it as soon as you are done");
	});

	it("does not LOG the anchorless whole-file claim, which is no fault", () => {
		registerSession(sb, "alice", process.pid);
		check("alice");
		const log = fs.existsSync(sb.errorLog())
			? fs.readFileSync(sb.errorLog(), "utf8")
			: "";
		expect(log).not.toContain("claiming the whole file");
	});

	it("warns a region write while a neighbour holds the whole file, naming the HELD subject", () => {
		registerSession(sb, "alice", process.pid);
		registerSession(sb, "bob", neighbourPid);
		check("alice");
		const reason = warning(check("bob", "Body of the first entry."));
		expect(reason).toContain(`${docMap} is also held by session alice`);
		expect(reason).toContain(`it covers ${docMap}#B1`);
	});

	it("warns a whole-file write while a neighbour holds one entry, naming the neighbour and keeping no lock of its own", () => {
		registerSession(sb, "alice", process.pid);
		registerSession(sb, "bob", neighbourPid);
		check("alice", "Body of the first entry.");
		const reason = warning(check("bob"));
		expect(reason).toContain("alice");
		const held = readLockedPaths();
		expect(held).toEqual([`${docMap}#B1`]);
	});

	it("falls back to the whole file when the anchor cannot be placed, and says so", () => {
		registerSession(sb, "alice", process.pid);
		const raw = check("alice", "a line this file does not hold");
		expect(raw).toContain("claims the WHOLE of");
		expect(raw).toContain("anchor not found");
		expect(readLockedPaths()).toContain(docMap);
	});

	it("logs that fallback as a fail-open, per mantahostels#103 §6", () => {
		registerSession(sb, "alice", process.pid);
		check("alice", "a line this file does not hold");
		expect(fs.readFileSync(sb.errorLog(), "utf8")).toContain(
			"claiming the whole file",
		);
	});

	it("falls back, and logs, when the map cannot be read at all", () => {
		registerSession(sb, "alice", process.pid);
		fs.rmSync(inRepo(docMap));
		const raw = check("alice", "Body of the first entry.");
		expect(raw).toContain("claims the WHOLE of");
		expect(fs.readFileSync(sb.errorLog(), "utf8")).toContain(
			"could not be read",
		);
	});

	it("leaves every other guarded path on the whole-file claim", () => {
		registerSession(sb, "alice", process.pid);
		registerSession(sb, "bob", neighbourPid);
		fs.writeFileSync(inRepo("docs/other.md"), "### B1 · x\n\nBody A.\n");
		out(["check", inRepo("docs/other.md"), "alice", "Body A."]);
		expect(readLockedPaths()).toEqual(["docs/other.md"]);
		const raw = out(["check", inRepo("docs/other.md"), "bob", "Body A."]);
		expect(warning(raw)).toContain("docs/other.md is also held by session");
	});

	const commitMap = () => {
		gitRepo(sb);
		execFileSync("git", ["add", "--", docMap], { cwd: sb.repo });
		execFileSync("git", ["commit", "-qm", "map", "--", docMap], {
			cwd: sb.repo,
		});
	};

	it("releases every region a bare path names", () => {
		commitMap();
		registerSession(sb, "alice", process.pid);
		check("alice", "Body of the first entry.");
		check("alice", "Body of the second entry.");
		const r = cli(["release", inRepo(docMap)], {
			CLAUDE_CODE_SESSION_ID: "alice",
		});
		expect(r.stdout).toContain(`Released ${docMap}#B1`);
		expect(r.stdout).toContain(`Released ${docMap}#B2`);
		expect(store.listLocks()).toEqual([]);
	});

	it("leaves a neighbour's region alone when a bare path is released", () => {
		commitMap();
		registerSession(sb, "alice", process.pid);
		registerSession(sb, "bob", neighbourPid);
		check("alice", "Body of the first entry.");
		check("bob", "Body of the second entry.");
		const r = cli(["release", inRepo(docMap)], {
			CLAUDE_CODE_SESSION_ID: "alice",
		});
		expect(r.status).toBe(0);
		expect(r.stderr).not.toContain("not by this session");
		expect(readLockedPaths()).toEqual([`${docMap}#B2`]);
	});

	it("releases the whole-file claim too when the session holds both", () => {
		commitMap();
		registerSession(sb, "alice", process.pid);
		check("alice");
		check("alice", "Body of the first entry.");
		expect(store.listLocks()).toHaveLength(2);
		const r = cli(["release", inRepo(docMap)], {
			CLAUDE_CODE_SESSION_ID: "alice",
		});
		expect(r.status).toBe(0);
		expect(store.listLocks()).toEqual([]);
	});

	it("releases one region when the subject names one", () => {
		commitMap();
		registerSession(sb, "alice", process.pid);
		check("alice", "Body of the first entry.");
		check("alice", "Body of the second entry.");
		cli(["release", `${docMap}#B1`], { CLAUDE_CODE_SESSION_ID: "alice" });
		expect(readLockedPaths()).toEqual([`${docMap}#B2`]);
	});
});

describe("alloc-entry — the next free B<n>, taken atomically", () => {
	const docMap = "docs/doc-map.md";

	const neighbourPid = process.ppid;

	beforeEach(() =>
		fs.writeFileSync(
			inRepo(docMap),
			"# doc map\n\nv1.0 · 21 August 2026\n\n## Section B\n\n### B7 · The last one\n\nBody.\n",
		),
	);

	const alloc = (session: string) =>
		cli(["alloc-entry"], { CLAUDE_CODE_SESSION_ID: session });

	it("hands out max + 1 and claims the slot with it", () => {
		registerSession(sb, "alice", process.pid);
		const r = alloc("alice");
		expect(r.status).toBe(0);
		expect(r.stdout.trim()).toBe("B8");
		expect(readLockedPaths()).toEqual([`${docMap}#B8`]);
	});

	it("hands out the id above the high-water mark where a removed id sits above every live one (#2339)", () => {
		fs.writeFileSync(
			inRepo("docs/doc-map-high-water.json"),
			JSON.stringify({ highWaterMark: 9 }),
		);
		registerSession(sb, "alice", process.pid);
		expect(alloc("alice").stdout.trim()).toBe("B10");
	});

	it("warns, naming the missing high-water file and how to write it, yet still hands out an id (#3357)", () => {
		registerSession(sb, "alice", process.pid);
		const r = alloc("alice");
		expect(r.stdout.trim()).toBe("B8");
		expect(r.stderr).toContain("doc-map-high-water.json is missing");
		expect(r.stderr).toContain('{ "highWaterMark": <n> }');
	});

	it("gives a second session the NEXT id, not the same one", () => {
		registerSession(sb, "alice", process.pid);
		registerSession(sb, "bob", neighbourPid);
		expect(alloc("alice").stdout.trim()).toBe("B8");
		expect(alloc("bob").stdout.trim()).toBe("B9");
	});

	it("gives every id out once under real concurrency", async () => {
		const hosts = Array.from({ length: 6 }, () => spawn("sleep", ["30"]));
		try {
			const sessions = hosts.map((h, i) => {
				registerSession(sb, `s${i}`, h.pid as number);
				return `s${i}`;
			});
			const runs = await Promise.all(
				sessions.map(
					(session) =>
						new Promise<string>((resolve) => {
							const r = keptSpawn("concurrent").spawn(
								process.execPath,
								[SCRIPT, "alloc-entry"],
								{
									cwd: sb.repo,
									env: { ...process.env, CLAUDE_CODE_SESSION_ID: session },
								},
							);
							let stdout = "";
							r.stdout.on("data", (d) => {
								stdout += d;
							});
							r.on("close", () => resolve(stdout.trim()));
						}),
				),
			);
			expect(runs.every((id) => /^B\d+$/.test(id))).toBe(true);
			expect(new Set(runs).size).toBe(sessions.length);
		} finally {
			for (const h of hosts) h.kill();
		}
	});

	it("refuses rather than allocating while a neighbour holds the whole file, naming the holder", () => {
		registerSession(sb, "alice", process.pid);
		registerSession(sb, "bob", neighbourPid);
		store.acquire(docMap, store.identify("alice"));
		const r = alloc("bob");
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("alice");
		expect(r.stdout).toBe("");
	});

	it("walks past a held id without recording a want (#1487)", () => {
		registerSession(sb, "alice", process.pid);
		registerSession(sb, "bob", neighbourPid);
		store.acquire(`${docMap}#B8`, store.identify("alice"));
		expect(alloc("bob").stdout.trim()).toBe("B9");
		expect(store.readWants()).toEqual([]);
	});

	it("refuses on a path that takes no per-entry claim", () => {
		registerSession(sb, "alice", process.pid);
		const r = cli(["alloc-entry", inRepo("CLAUDE.md")], {
			CLAUDE_CODE_SESSION_ID: "alice",
		});
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("no id to allocate");
	});

	it("refuses when the map cannot be read, allocating nothing", () => {
		registerSession(sb, "alice", process.pid);
		fs.rmSync(inRepo(docMap));
		const r = alloc("alice");
		expect(r.status).toBe(1);
		expect(r.stdout).toBe("");
		expect(store.listLocks()).toEqual([]);
	});
});

describe("claim validates the region id it is handed (mantahostels#1313)", () => {
	const docMap = "docs/doc-map.md";

	beforeEach(() =>
		fs.writeFileSync(
			inRepo(docMap),
			[
				"# doc map",
				"",
				"v1.0 · 21 August 2026",
				"",
				"## Section A — document register",
				"",
				"Rows.",
				"",
				"## Section B — figures",
				"",
				"### B1 · The first",
				"",
				"Body of the first entry.",
				"",
			].join("\n"),
		),
	);

	const claim = (subject: string, session = "alice") =>
		cli(["claim", inRepo(subject)], { CLAUDE_CODE_SESSION_ID: session });

	const heldPaths = () => readLockedPaths();

	it("refuses an id the document has no region for, naming it and taking no claim", () => {
		registerSession(sb, "alice", process.pid);
		const r = claim(`${docMap}#A`);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("has no region `A`");
		expect(heldPaths()).toEqual([]);
	});

	it("names the sections the file actually has, so the caller can correct it", () => {
		registerSession(sb, "alice", process.pid);
		const r = claim(`${docMap}#Section`);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("section-a");
		expect(r.stderr).toContain("alloc-entry");
	});

	it("tells a poll loop the refusal is fatal, not contention", () => {
		registerSession(sb, "alice", process.pid);
		const r = claim(`${docMap}#A`);
		expect(r.stderr).toContain("RETRYING WILL NEVER CLEAR IT");
		expect(r.stderr).toContain("exit 2");
	});

	const bigMap = (last: number) => {
		const many = ["# doc map", "", "v1.0 · 21 August 2026", "", "## Section B"];
		for (let n = 1; n <= last; n++)
			many.push("", `### B${n} · Entry`, "", "Body.");
		fs.writeFileSync(inRepo(docMap), `${many.join("\n")}\n`);
	};

	it("truncates the id list", () => {
		registerSession(sb, "alice", process.pid);
		const many = ["# doc map", "", "v1.0 · 21 August 2026"];
		for (let n = 1; n <= 20; n++) many.push("", `## Chapter ${n}`, "", "Text.");
		fs.writeFileSync(inRepo(docMap), `${many.join("\n")}\n`);
		const r = claim(`${docMap}#nonesuch`);
		expect(r.stderr).toMatch(/and \d+ more/);
		expect(r.stderr).not.toContain("chapter-20");
	});

	it("shows the entries AROUND a mistyped entry id, not the first twelve", () => {
		registerSession(sb, "alice", process.pid);
		bigMap(40);
		fs.appendFileSync(inRepo(docMap), "\n### B60 · The last\n\nBody.\n");
		const r = claim(`${docMap}#B50`);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("B40");
		expect(r.stderr).not.toMatch(/\bB1,/);
	});

	it("claims a region the document does have", () => {
		registerSession(sb, "alice", process.pid);
		expect(claim(`${docMap}#B1`).status).toBe(0);
		expect(heldPaths()).toEqual([`${docMap}#B1`]);
	});

	it("claims a `## ` section by its slug", () => {
		registerSession(sb, "alice", process.pid);
		expect(claim(`${docMap}#section-b-preamble`).status).toBe(0);
		expect(heldPaths()).toEqual([`${docMap}#section-b-preamble`]);
	});

	it("still claims an append slot alloc-entry handed out (mantahostels#970)", () => {
		registerSession(sb, "alice", process.pid);
		expect(claim(`${docMap}#B2`).status).toBe(0);
		expect(heldPaths()).toEqual([`${docMap}#B2`]);
	});

	it("refuses `#section-a` on the map, routing the caller to the sidecar and its generator, and taking no claim", () => {
		registerSession(sb, "alice", process.pid);
		const r = claim(`${docMap}#section-a`);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("§A register tables are derived");
		expect(r.stderr).toContain("docs/doc-map-classes.json#A:<path>");
		expect(r.stderr).toContain(
			`node ${coreFile("scripts/generate-doc-map-section-a.js")}`,
		);
		expect(r.stderr).toContain("RETRYING WILL NEVER CLEAR IT");
		expect(heldPaths()).toEqual([]);
	});

	it("refuses a §A row id on the map, which mantahostels#1414 waved through as a slot, saying §A is derived and taking no claim", () => {
		registerSession(sb, "alice", process.pid);
		const r = claim(`${docMap}#A:docs/brand-new.md`);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("§A register tables are derived");
		expect(heldPaths()).toEqual([]);
	});

	it("lets the generator claim §A, which is the one caller that writes it", () => {
		registerSession(sb, "alice", process.pid);
		const r = cli(["claim", inRepo(`${docMap}#section-a`), "--generator"], {
			CLAUDE_CODE_SESSION_ID: "alice",
		});
		expect(r.status).toBe(0);
		expect(heldPaths()).toEqual([`${docMap}#section-a`]);
	});

	it("still mints `section-a` on the write hook's own route, which is ungated", () => {
		registerSession(sb, "alice", process.pid);
		cli(["check", inRepo(docMap), "alice", "Rows."], {
			CLAUDE_CODE_SESSION_ID: "alice",
		});
		expect(heldPaths()).toEqual([`${docMap}#section-a`]);
	});

	it("refuses the same subject inside a `claim-all` set, saying §A is derived and taking no lock", () => {
		registerSession(sb, "alice", process.pid);
		const r = cli(
			["claim-all", inRepo(`${docMap}#B1`), inRepo(`${docMap}#section-a`)],
			{ CLAUDE_CODE_SESSION_ID: "alice" },
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("§A register tables are derived");
		expect(heldPaths()).toEqual([]);
	});

	it("keeps §A's rows out of the sections a mistyped id is offered (mantahostels#1414)", () => {
		registerSession(sb, "alice", process.pid);
		fs.writeFileSync(
			inRepo(docMap),
			[
				"# doc map",
				"",
				"v1.0 · 21 August 2026",
				"",
				"## Section A — document register",
				"",
				"| `docs/alpha.md` | a doc | `source-of-truth` | Direct | — |",
				"| `docs/beta.md` | a doc | `source-of-truth` | Direct | — |",
				"",
				"## Section B — figures",
				"",
				"### B1 · The first",
				"",
				"Body.",
				"",
			].join("\n"),
		);
		const r = claim(`${docMap}#sektion-a`);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("section-a");
		expect(r.stderr).not.toContain("A:docs/alpha.md");
	});

	it("refuses a B<n> BELOW the next free id that no entry uses, naming it, offering alloc-entry and taking no claim", () => {
		registerSession(sb, "alice", process.pid);
		fs.appendFileSync(inRepo(docMap), "\n### B5 · The last\n\nBody.\n");
		const r = claim(`${docMap}#B3`);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("has no region `B3`");
		expect(r.stderr).toContain("alloc-entry");
		expect(heldPaths()).toEqual([]);
	});

	it("falls open when the map cannot be read, claiming as it did before", () => {
		registerSession(sb, "alice", process.pid);
		fs.rmSync(inRepo(docMap));
		expect(claim(`${docMap}#B1`).status).toBe(0);
		expect(heldPaths()).toEqual([`${docMap}#B1`]);
	});

	it("SAYS the claim went unvalidated when the map cannot be read", () => {
		registerSession(sb, "alice", process.pid);
		fs.rmSync(inRepo(docMap));
		const r = claim(`${docMap}#B1`);
		expect(r.stderr).toContain("was never checked against it");
		expect(r.stderr).toContain("check-guard-errors.js");
	});

	it("leaves a bare path alone — there is no region to check", () => {
		registerSession(sb, "alice", process.pid);
		expect(claim(docMap).status).toBe(0);
		expect(heldPaths()).toEqual([docMap]);
	});

	it("leaves a `#` in an unregioned path alone", () => {
		registerSession(sb, "alice", process.pid);
		expect(claim("docs/plan#1.md").status).toBe(0);
		expect(heldPaths()).toEqual(["docs/plan#1.md"]);
	});
});

describe("warns when a regioned path is claimed with no region (mantahostels#1856)", () => {
	const docMap = "docs/doc-map.md";
	const sidecar = "docs/doc-map-classes.json";
	const whole = "takes the WHOLE file";

	const writeMap = () =>
		fs.writeFileSync(
			inRepo(docMap),
			[
				"# doc map",
				"",
				"v1.0 · 21 August 2026",
				"",
				"## Section A — document register",
				"",
				"| `docs/alpha.md` | a doc | `source-of-truth` | Direct | — |",
				"",
				"## Section B — figures",
				"",
				"### B1 · The first",
				"",
				"Body.",
				"",
				"### B2 · The second",
				"",
				"Body.",
				"",
			].join("\n"),
		);

	beforeEach(() => {
		writeMap();
		registerSession(sb, "alice", process.pid);
	});

	const claim = (subject: string) =>
		cli(["claim", inRepo(subject)], { CLAUDE_CODE_SESSION_ID: "alice" });

	const heldPaths = () => readLockedPaths();

	it("warns that it takes the whole file, and still takes the claim at exit 0", () => {
		const r = claim(docMap);
		expect(r.status).toBe(0);
		expect(r.stderr).toContain(whole);
		expect(heldPaths()).toEqual([docMap]);
	});

	it("lists the regions the file has, in the two shapes it still holds", () => {
		const { stderr } = claim(docMap);
		expect(stderr).toContain("section-a");
		expect(stderr).toContain("2 `B<n>` entries, B1 to B2");
		expect(stderr).not.toContain("register row");
	});

	it("names alloc-entry as the route to a new entry's slot", () => {
		expect(claim(docMap).stderr).toContain(`alloc-entry ${docMap}`);
	});

	it("reads the sidecar's keys, which parse under a different reader (mantahostels#1848)", () => {
		fs.writeFileSync(
			inRepo(sidecar),
			JSON.stringify(
				{ "docs/alpha.md": { class: "x" }, "docs/beta.md": { class: "y" } },
				null,
				2,
			),
		);
		const r = claim(sidecar);
		expect(r.status).toBe(0);
		expect(r.stderr).toContain("2 `A:<path>` register rows");
		expect(r.stderr).not.toContain("Its regions: head");
	});

	it("offers alloc-entry only where `B<n>` entries exist", () => {
		fs.writeFileSync(
			inRepo(sidecar),
			JSON.stringify({ "docs/alpha.md": { class: "x" } }, null, 2),
		);
		expect(claim(sidecar).stderr).not.toContain("alloc-entry");
	});

	it("offers no alloc-entry line when the document could not be read", () => {
		fs.rmSync(inRepo(docMap));
		expect(claim(docMap).stderr).not.toContain("alloc-entry");
	});

	it("gives the entry range numerically, not by document order", () => {
		fs.writeFileSync(
			inRepo(docMap),
			[
				"# doc map",
				"",
				"## Section B — figures",
				"",
				"### B40 · Out of order",
				"",
				"Body.",
				"",
				"### B7 · Also out of order",
				"",
				"Body.",
				"",
			].join("\n"),
		);
		expect(claim(docMap).stderr).toContain("2 `B<n>` entries, B7 to B40");
	});

	it("says nothing when the claim names a region", () => {
		const r = claim(`${docMap}#B1`);
		expect(r.status).toBe(0);
		expect(r.stderr).not.toContain(whole);
	});

	it("says nothing on a watched path that has no regions", () => {
		const r = claim("docs/operating-manual.md");
		expect(r.status).toBe(0);
		expect(r.stderr).not.toContain(whole);
	});

	it("leaves a misspelt region exit 2, naming it, and does NOT also warn", () => {
		const r = claim(`${docMap}#sektion-a`);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("has no region `sektion-a`");
		expect(r.stderr).not.toContain(whole);
	});

	it("warns that it takes the whole file even where a neighbour holds it", () => {
		store.acquire(docMap, live(sb, "bob"));
		const r = claim(docMap);
		expect(r.status).toBe(3);
		expect(r.stderr).toContain(whole);
	});

	it("still takes the claim when the map cannot be read", () => {
		fs.rmSync(inRepo(docMap));
		const r = claim(docMap);
		expect(r.status).toBe(0);
		expect(r.stderr).toContain(whole);
		expect(r.stderr).not.toContain("Its regions:");
		expect(heldPaths()).toEqual([docMap]);
	});

	describe("claim-all", () => {
		const claimAll = (...subjects: string[]) =>
			cli(["claim-all", ...subjects.map(inRepo)], {
				CLAUDE_CODE_SESSION_ID: "alice",
			});

		it("warns once, about the offending subject alone", () => {
			const r = claimAll(docMap, "docs/operating-manual.md");
			expect(r.status).toBe(0);
			expect(r.stderr.split(whole)).toHaveLength(2);
			expect(r.stderr).not.toContain(
				"operating-manual.md is claimed per region",
			);
		});

		it("warns once per offending subject, not once per call, naming the sidecar in its own warning", () => {
			fs.writeFileSync(
				inRepo(sidecar),
				JSON.stringify({ "docs/alpha.md": { class: "x" } }, null, 2),
			);
			const r = claimAll(docMap, sidecar);
			expect(r.status).toBe(0);
			expect(r.stderr.split(whole)).toHaveLength(3);
			expect(r.stderr).toContain(`${sidecar} is claimed per region`);
		});

		it("says nothing when every regioned subject names its region", () => {
			const r = claimAll(`${docMap}#B1`, "docs/operating-manual.md");
			expect(r.status).toBe(0);
			expect(r.stderr).not.toContain(whole);
		});

		it("keeps the misspelt-region refusal ahead of the warn", () => {
			const r = claimAll(docMap, `${docMap}#sektion-a`);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("has no region `sektion-a`");
			expect(r.stderr).not.toContain(whole);
		});
	});
});

describe("warns on a `### B<n>` this session never allocated (mantahostels#1424)", () => {
	const docMap = "docs/doc-map.md";

	beforeEach(() =>
		fs.writeFileSync(
			inRepo(docMap),
			[
				"# doc map",
				"",
				"v1.0 · 21 August 2026",
				"",
				"## Section B — figures",
				"",
				"### B7 · The last one",
				"",
				"Body.",
				"",
			].join("\n"),
		),
	);

	const check = (session: string, ids: string, anchor = "Body.") =>
		out(["check", inRepo(docMap), session, anchor, String(anchor.length), ids]);

	const context = (raw: string) =>
		raw ? JSON.parse(raw).hookSpecificOutput.additionalContext : "";

	it("names the id and the alloc-entry recipe", () => {
		registerSession(sb, "alice", process.pid);
		const said = context(check("alice", "B8"));
		expect(said).toContain("B8");
		expect(said).toContain("alloc-entry docs/doc-map.md");
	});

	it("says nothing about an id alloc-entry handed this session", () => {
		registerSession(sb, "alice", process.pid);
		expect(
			cli(["alloc-entry"], { CLAUDE_CODE_SESSION_ID: "alice" }).stdout.trim(),
		).toBe("B8");
		expect(context(check("alice", "B8"))).not.toContain("B8");
	});

	it("says nothing when the write introduces no heading", () => {
		registerSession(sb, "alice", process.pid);
		expect(check("alice", "")).toBe("");
	});

	it("says nothing while this session holds the file whole", () => {
		registerSession(sb, "alice", process.pid);
		store.acquire(docMap, store.identify("alice"));
		expect(context(check("alice", "B8"))).not.toContain("B8");
	});

	it("warns rather than denying, even on an id nobody allocated", () => {
		registerSession(sb, "alice", process.pid);
		const json = JSON.parse(check("alice", "B8"));
		expect(json.hookSpecificOutput.permissionDecision).toBeUndefined();
	});

	it("names every unallocated id at once", () => {
		registerSession(sb, "alice", process.pid);
		const said = context(check("alice", "B8,B9"));
		expect(said).toContain("B8");
		expect(said).toContain("B9");
	});

	it("ignores ids forwarded for a path that takes no region claims", () => {
		registerSession(sb, "alice", process.pid);
		expect(
			out(["check", inRepo("docs/other.md"), "alice", "", "0", "B8"]),
		).toBe("");
	});

	it("ignores a malformed id rather than naming it back", () => {
		registerSession(sb, "alice", process.pid);
		expect(check("alice", "B8x,../etc")).toBe("");
	});
});

describe("list says when a claim is one region, not the file (mantahostels#1313)", () => {
	const docMap = "docs/doc-map.md";

	it("marks a region claim as covering one region", () => {
		registerSession(sb, "alice", process.pid);
		store.acquire(`${docMap}#B190`, store.identify("alice"));
		const printed = out(["list"]);
		expect(printed).toContain("ONE REGION (B190)");
		expect(printed).toContain("its other regions are free");
	});

	it("says nothing of the sort about a whole-file claim", () => {
		registerSession(sb, "alice", process.pid);
		store.acquire(docMap, store.identify("alice"));
		expect(out(["list"])).not.toContain("ONE REGION");
	});

	it("leaves the path column a bare subject, greppable by filename", () => {
		registerSession(sb, "alice", process.pid);
		store.acquire(`${docMap}#B190`, store.identify("alice"));
		const line = out(["list"]).trim().split("\n")[0];
		expect(line.split("\t")[0]).toBe(`HELD   ${docMap}#B190`);
	});
});

describe("releasing a region the rest of the file's dirt no longer pins (mantahostels#1434)", () => {
	const docMap = "docs/doc-map.md";

	const doc = (b196: string, b197: string) =>
		[
			"# doc map",
			"",
			"v1.0 · 21 August 2026",
			"",
			"## Section B — figures",
			"",
			"### B196 · The first",
			"",
			b196,
			"",
			"### B197 · The second",
			"",
			b197,
			"",
		].join("\n");

	const writeMap = (text: string) => fs.writeFileSync(inRepo(docMap), text);
	const alice = () => {
		registerSession(sb, "alice", process.pid);
		return store.identify("alice");
	};
	const release = (subject: string, ...flags: string[]) =>
		cli(["release", ...flags, subject], { CLAUDE_CODE_SESSION_ID: "alice" });

	const committed = buildSeededRepo({
		[docMap]: doc("B196 as committed.", "B197 as committed."),
	});

	beforeEach(() => {
		committed.instantiate(sb.repo);
	});

	it("releases a committed region while a neighbour's edit sits elsewhere", () => {
		store.acquire(`${docMap}#B196`, alice());
		writeMap(doc("B196 as committed.", "B197, mid-edit by a neighbour."));

		expect(release(`${docMap}#B196`).status).toBe(0);
		expect(store.listLocks()).toEqual([]);
	});

	it("still refuses while the claimed region itself is dirty, naming the region", () => {
		store.acquire(`${docMap}#B196`, alice());
		writeMap(doc("B196, half-rewritten.", "B197 as committed."));

		const r = release(`${docMap}#B196`);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(`${docMap}#B196 has uncommitted changes`);
	});

	it("drops a claim on a region that has vanished from the document", () => {
		store.acquire(`${docMap}#B999`, alice());
		expect(release(`${docMap}#B999`).status).toBe(0);
		expect(store.listLocks()).toEqual([]);
	});
});

describe("release-committed — the claim goes back when the commit lands (mantahostels#2336, #2058)", () => {
	const docMap = "docs/doc-map.md";
	const sidecar = "docs/doc-map-classes.json";

	const neighbourPid = process.ppid;

	const releaseCommitted = (sid: string, paths: string[]) =>
		cli(["release-committed", ...paths], { CLAUDE_CODE_SESSION_ID: sid });

	const held = (subject: string) => readLockedPaths().includes(subject);

	const environment = () => {
		const other = "docs/environment.md";
		fs.writeFileSync(inRepo(other), "notes\n");
		commitAll(sb, "environment");
		return other;
	};

	const committed = buildSeededRepo({
		[docMap]: "# doc map\n",
		[sidecar]: "{}\n",
	});

	beforeEach(() => {
		committed.instantiate(sb.repo);
	});

	it("drops this session's whole-file claim on the doc map when the commit touched it", () => {
		store.acquire(docMap, live(sb, "alice"));

		const r = releaseCommitted("alice", [docMap]);

		expect(r.status).toBe(0);
		expect(r.stdout).toContain(`Released ${docMap}`);
		expect(held(docMap)).toBe(false);
	});

	it("covers the class sidecar too", () => {
		store.acquire(sidecar, live(sb, "alice"));

		expect(releaseCommitted("alice", [sidecar]).stdout).toContain(
			`Released ${sidecar}`,
		);
		expect(held(sidecar)).toBe(false);
	});

	it("takes an absolute path, which is what git hands the hook's caller", () => {
		store.acquire(docMap, live(sb, "alice"));

		expect(releaseCommitted("alice", [inRepo(docMap)]).stdout).toContain(
			`Released ${docMap}`,
		);
		expect(held(docMap)).toBe(false);
	});

	it("leaves a REGION claim standing — one region is cheap, and mantahostels#2336 scopes to whole-file", () => {
		const subject = `${docMap}#section-b`;
		store.acquire(subject, live(sb, "alice"));

		const r = releaseCommitted("alice", [docMap]);

		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(
			new RegExp(
				`^Kept ${subject} — a region claim, which a commit never releases`,
			),
		);
		expect(held(subject)).toBe(true);
		expect(
			JSON.parse(fs.readFileSync(store.paths.keptClaimsLog(), "utf8")),
		).toMatchObject({ path: subject, verdict: "region", own: null });
	});

	it("reads a --commit that names no full sha as a path, and still releases the rest (#3746)", () => {
		const other = environment();
		store.acquire(other, live(sb, "alice"));

		const r = cli(["release-committed", "--commit", other], {
			CLAUDE_CODE_SESSION_ID: "alice",
		});

		expect(r.stdout).toContain(`Released ${other}`);
		expect(held(other)).toBe(false);
	});

	it("drops a claim on a path that takes no regions (#2058)", () => {
		const other = environment();
		store.acquire(other, live(sb, "alice"));

		const r = releaseCommitted("alice", [other]);

		expect(r.status).toBe(0);
		expect(r.stdout).toContain(`Released ${other}`);
		expect(held(other)).toBe(false);
	});

	it("drops a detect-only scripts/ claim too, so `list` stops showing a finished file", () => {
		const script = "scripts/tool.js";
		fs.mkdirSync(inRepo("scripts"), { recursive: true });
		fs.writeFileSync(inRepo(script), "// tool\n");
		commitAll(sb, "tool");
		store.acquire(script, live(sb, "alice"));

		expect(releaseCommitted("alice", [script]).stdout).toContain(
			`Released ${script}`,
		);
		expect(held(script)).toBe(false);
	});

	it("names every released path on ONE line, and the dirty one it kept on another (#2148)", () => {
		const other = environment();
		const me = live(sb, "alice");
		for (const p of [docMap, sidecar, other]) store.acquire(p, me);
		fs.writeFileSync(inRepo(other), "notes\nhalf an edit\n");

		const r = releaseCommitted("alice", [docMap, sidecar, other]);

		const [released, kept, ...rest] = r.stdout.trim().split("\n");
		expect(rest).toEqual([]);
		expect(released).toContain(docMap);
		expect(released).toContain(sidecar);
		expect(released).not.toContain(other);
		expect(kept).toMatch(new RegExp(`^Kept ${other} — `));
		expect(held(other)).toBe(true);
	});

	it("leaves a claim the commit did not touch", () => {
		store.acquire(docMap, live(sb, "alice"));

		const r = releaseCommitted("alice", [sidecar]);

		expect(r.stdout).toBe(
			`Released nothing — this session holds no whole-file claim on ${sidecar}.\n`,
		);
		expect(held(docMap)).toBe(true);
	});

	it("never drops a neighbour's claim, however the commit was spelt", () => {
		registerSession(sb, "bob", neighbourPid);
		store.acquire(docMap, store.identify("bob"));
		live(sb, "alice");

		const r = releaseCommitted("alice", [docMap]);

		expect(r.status).toBe(0);
		expect(r.stdout).toContain("Released nothing");
		expect(held(docMap)).toBe(true);
	});

	it("keeps the claim on a file the commit left dirty, and says so in ONE line (#2148)", () => {
		store.acquire(docMap, live(sb, "alice"));
		fs.writeFileSync(inRepo(docMap), "# doc map\nhalf an edit\n");

		const r = releaseCommitted("alice", [docMap]);

		expect(r.status).toBe(0);
		expect(r.stdout.trim().split("\n")).toHaveLength(1);
		expect(r.stdout).toMatch(new RegExp(`^Kept ${docMap} — `));
		expect(r.stderr).toBe("");
		expect(held(docMap)).toBe(true);
	});

	it("does nothing at all without a session id — a person's own terminal commit", () => {
		store.acquire(docMap, live(sb, "alice"));

		const r = cli(["release-committed", docMap], {
			CLAUDE_CODE_SESSION_ID: "",
		});

		expect(r.status).toBe(0);
		expect(r.stdout).toBe("");
		expect(held(docMap)).toBe(true);
		expect(fs.existsSync(sb.errorLog())).toBe(false);
	});

	const aliceWrites = (rel: string, text: string) => {
		out(["check", inRepo(rel), "alice"]);
		fs.writeFileSync(inRepo(rel), text);
		out(["record", inRepo(rel), "alice"]);
	};

	it("reports a clobber of the holder's own bytes even where the release is refused (mantahostels#332, mantahostels#420)", () => {
		live(sb, "alice");
		aliceWrites(docMap, "alice's work\n");
		commitAll(sb, "alice");
		fs.writeFileSync(inRepo(docMap), "restored from a backup\n");

		const r = releaseCommitted("alice", [docMap]);

		expect(r.status).toBe(0);
		expect(r.stderr).toContain("has changed since this session");
		expect(held(docMap)).toBe(true);
		const sha = r.stderr.match(/git cat-file -p ([0-9a-f]{40,64})/)?.[1];
		expect(
			execFileSync("git", ["cat-file", "-p", sha as string], {
				cwd: sb.repo,
				encoding: "utf8",
			}),
		).toBe("alice's work\n");
	});

	it("tells a refused reader the pin STANDS, not that it went with the record (mantahostels#2370)", () => {
		live(sb, "alice");
		aliceWrites(docMap, "alice's work\n");
		commitAll(sb, "alice");
		fs.writeFileSync(inRepo(docMap), "restored from a backup\n");

		const r = releaseCommitted("alice", [docMap]);

		expect(r.status).toBe(0);
		expect(r.stderr).toContain("Nothing was released here");
		expect(r.stderr).not.toContain("dropped either way");
		expect(held(docMap)).toBe(true);
	});

	it("keeps the released branch's closing, where the pin really did go", () => {
		live(sb, "alice");
		aliceWrites(docMap, "alice's work\n");
		fs.writeFileSync(inRepo(docMap), "restored from a backup\n");
		commitAll(sb, "clobbered");

		const r = releaseCommitted("alice", [docMap]);

		expect(r.status).toBe(0);
		expect(r.stdout).toContain(`Released ${docMap}`);
		expect(r.stderr).toContain("dropped either way");
		expect(r.stderr).not.toContain("Nothing was released here");
		expect(held(docMap)).toBe(false);
	});

	it("exits 0 on a commit that touched no claimed path, saying it released nothing", () => {
		live(sb, "alice");
		const r = releaseCommitted("alice", ["app/page.tsx"]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("Released nothing");
	});
});

describe("releasing once the holder's own hunks have landed (#2148)", () => {
	const notes = "docs/notes.md";
	const seed = "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\n";
	const theirs = seed.replace("one", "ONE");
	const both = theirs.replace("nine", "NINE");
	const herHunkOnly = seed.replace("nine", "NINE");

	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: sb.repo, encoding: "utf8" });

	const held = () => readLockedPaths().includes(notes);

	const aliceWrites = (text: string) => {
		out(["check", inRepo(notes), "alice"]);
		fs.writeFileSync(inRepo(notes), text);
		out(["record", inRepo(notes), "alice"]);
	};

	const commitOnly = (text: string) => {
		const disk = fs.readFileSync(inRepo(notes), "utf8");
		fs.writeFileSync(inRepo(notes), text);
		git("add", "--", notes);
		git("commit", "-q", "-m", "alice's hunk");
		fs.writeFileSync(inRepo(notes), disk);
	};

	const release = (...args: string[]) =>
		cli(["release", ...args, notes], { CLAUDE_CODE_SESSION_ID: "alice" });

	const committed = buildSeededRepo({ [notes]: seed });

	beforeEach(() => {
		committed.instantiate(sb.repo);
		live(sb, "alice");
		fs.writeFileSync(inRepo(notes), theirs);
	});

	it("gives the claim back at the commit, through .husky/post-commit's release step, with the neighbour's hunk still uncommitted", () => {
		aliceWrites(both);
		commitOnly(herHunkOnly);

		const r = releaseClaimsRow(
			buildRunIo({
				cwd: sb.repo,
				env: {
					...process.env,
					CLAUDE_CODE_SESSION_ID: "alice",
					GIT_INDEX_FILE: ".git/index",
				},
			}),
			PROGRAMS,
		);

		expect(r.exit).toBe(0);
		expect(r.stdout).toContain(`Released ${notes}`);
		expect(r.stdout).toContain(
			`Still carrying other sessions' uncommitted changes, none of this session's: ${notes}.`,
		);
		expect(held()).toBe(false);
		expect(fs.readFileSync(inRepo(notes), "utf8")).toBe(both);
		expect(git("diff", "--", notes)).toContain("+ONE");
	});

	it("keeps the claim while a hunk of the holder's own is uncommitted, saying so and offering no --not-mine (mantahostels#63)", () => {
		aliceWrites(both.replace("five", "FIVE"));
		commitOnly(herHunkOnly);

		const r = cli(["release-committed", notes], {
			CLAUDE_CODE_SESSION_ID: "alice",
		});

		expect(r.stdout).toBe(
			`Kept ${notes} — an uncommitted change of this session's own is still in it; the commit that lands it releases the claim.\n`,
		);
		expect(held()).toBe(true);
	});

	describe("the overlay's attribution after it", () => {
		const mine = () => attributeDirty([notes], { sessionId: "alice" }).mine;
		const releaseCommitted = () =>
			cli(["release-committed", notes], { CLAUDE_CODE_SESSION_ID: "alice" });

		it("stops carrying the file once the commit landed all of the holder's hunks", () => {
			aliceWrites(both);
			expect(mine()).toEqual([notes]);
			commitOnly(herHunkOnly);

			expect(releaseCommitted().stdout).toContain(`Released ${notes}`);
			expect(mine()).toEqual([]);
		});

		it("still carries it while a hunk of the holder's own is uncommitted", () => {
			aliceWrites(both.replace("five", "FIVE"));
			commitOnly(herHunkOnly);

			expect(releaseCommitted().stdout).toContain(`Kept ${notes}`);
			expect(mine()).toEqual([notes]);
		});

		it("still leaves it out once the neighbour writes to it after the release", () => {
			aliceWrites(both);
			commitOnly(herHunkOnly);
			releaseCommitted();

			fs.writeFileSync(inRepo(notes), both.replace("five", "FIVE"));

			expect(mine()).toEqual([]);
		});

		it("leaves it out after a --not-mine release the proof could not make", () => {
			aliceWrites(theirs.replace("two", "TWO"));
			commitOnly(seed.replace("two", "TWO"));

			expect(release("--not-mine").status).toBe(0);
			expect(mine()).toEqual([]);
		});

		it("carries it again once the holder writes to it after the release", () => {
			aliceWrites(both);
			commitOnly(herHunkOnly);
			releaseCommitted();

			aliceWrites(both.replace("five", "FIVE"));

			expect(mine()).toEqual([notes]);
		});
	});

	it("releases by hand on the same proof, saying the dirt left behind is not its own", () => {
		aliceWrites(both);
		commitOnly(herHunkOnly);

		const r = release();

		expect(r.status).toBe(0);
		expect(r.stdout).toContain(`Released ${notes}.`);
		expect(r.stdout).toContain("other sessions'");
		expect(held()).toBe(false);
	});

	it("refuses a hand release while a hunk of its own is uncommitted, even under --not-mine", () => {
		aliceWrites(both);

		for (const r of [release(), release("--not-mine")]) {
			expect(r.status).toBe(1);
			expect(r.stderr).toContain(
				"still holds an uncommitted change of this session's own",
			);
			expect(r.stderr).not.toContain("--not-mine");
		}
		expect(held()).toBe(true);
	});

	it("counts a hunk staged but never committed as the holder's own, though the disk no longer shows it", () => {
		aliceWrites(both.replace("five", "FIVE"));
		git("add", "--", notes);
		aliceWrites(both);
		commitOnly(herHunkOnly);
		fs.writeFileSync(inRepo(notes), herHunkOnly.replace("five", "FIVE"));
		git("add", "--", notes);
		fs.writeFileSync(inRepo(notes), both);

		expect(release().status).toBe(1);
		expect(held()).toBe(true);
	});

	it("counts a write no hook re-pinned as the holder's own, and keeps the claim without offering --not-mine", () => {
		aliceWrites(both);
		commitOnly(herHunkOnly);
		fs.writeFileSync(inRepo(notes), both.replace("five", "FIVE"));

		const r = release("--not-mine");

		expect(r.status).toBe(1);
		expect(r.stderr).toContain("an uncommitted change of this session's own");
		expect(held()).toBe(true);
	});

	it("names `release --not-mine` where it cannot prove whose the dirt is — a hunk abutting a neighbour's, the known gap — and that releases", () => {
		aliceWrites(theirs.replace("two", "TWO"));
		commitOnly(seed.replace("two", "TWO"));

		const kept = cli(["release-committed", notes], {
			CLAUDE_CODE_SESSION_ID: "alice",
		});
		const refused = release();

		expect(kept.stdout).toContain(`Kept ${notes}`);
		expect(kept.stdout).toContain(`release --not-mine ${notes}`);
		expect(refused.status).toBe(1);
		expect(refused.stderr).toContain(`release --not-mine ${notes}`);
		expect(held()).toBe(true);

		const r = release("--not-mine");

		expect(r.status).toBe(0);
		expect(r.stdout).toContain("on this session's word (--not-mine)");
		expect(held()).toBe(false);
	});

	it("logs each keep with its verdict, own, session and commit, and nothing for a release (#3746)", () => {
		aliceWrites(theirs.replace("two", "TWO"));
		commitOnly(seed.replace("two", "TWO"));
		const sha = git("rev-parse", "HEAD").trim();

		const kept = cli(["release-committed", "--commit", sha, notes], {
			CLAUDE_CODE_SESSION_ID: "alice",
		});
		expect(kept.stdout).toContain(`Kept ${notes}`);

		const log = store.paths.keptClaimsLog();
		const rows = () =>
			fs
				.readFileSync(log, "utf8")
				.trim()
				.split("\n")
				.map((l) => JSON.parse(l));
		expect(rows()).toEqual([
			{
				at: expect.any(String),
				path: notes,
				verdict: "dirty",
				own: "unproven",
				session: "alice",
				commit: sha,
			},
		]);

		cli(["release-committed", notes], { CLAUDE_CODE_SESSION_ID: "alice" });
		expect(rows()[1]).toMatchObject({ path: notes, commit: null });
		release("--not-mine");
		cli(["release-committed", notes], { CLAUDE_CODE_SESSION_ID: "alice" });
		expect(rows()).toHaveLength(2);
	});

	it("still finds a clean pending hunk where another hunk conflicts", () => {
		aliceWrites(theirs.replace("two", "TWO").replace("nine", "NINE"));
		commitOnly(seed.replace("two", "TWO"));

		const r = release();

		expect(r.status).toBe(1);
		expect(r.stderr).toContain("an uncommitted change of this session's own");
		expect(held()).toBe(true);
	});

	it("takes no preBlob where the file holds an earlier edit of the session's own — a resumed retake (mantahostels#63)", () => {
		aliceWrites(both.replace("five", "FIVE"));
		fs.rmSync(core.paths.lock(notes));
		aliceWrites(both.replace("five", "FIVE"));
		commitOnly(herHunkOnly);

		const lock = JSON.parse(fs.readFileSync(core.paths.lock(notes), "utf8"));
		expect(lock.preBlob).toBeNull();
		expect(release().status).toBe(1);
		expect(held()).toBe(true);
	});
});

describe("one claim store across seats (#383)", () => {
	const seat = (name: string) => path.join(path.dirname(sb.home), name);

	const runOn = (dir: string, sessionId: string, args: string[]) => {
		fs.mkdirSync(path.join(dir, "sessions"), { recursive: true });
		fs.writeFileSync(
			path.join(dir, "sessions", `${process.pid}.json`),
			JSON.stringify({
				pid: process.pid,
				sessionId,
				procStart: proc.readProcStartOf(process.pid),
				status: "idle",
				cwd: sb.repo,
			}),
		);
		return cli(args, {
			CLAUDE_CONFIG_DIR: dir,
			CLAUDE_CODE_SESSION_ID: sessionId,
		});
	};

	it("warns a seat-3 session of the file a seat-2 session holds, naming the holder", () => {
		const file = inRepo("docs/seat.md");
		expect(
			runOn(seat(".claude2"), "alice", ["claim", file, "alice"]).status,
		).toBe(0);

		const r = runOn(seat(".claude3"), "bob", ["claim", file, "bob"]);
		expect(r.status).toBe(3);
		expect(r.stderr).toContain("also held by session alice");
		expect(
			runOn(seat(".claude3"), "bob", ["claim", inRepo("docs/other.md"), "bob"])
				.status,
		).toBe(0);
	});

	it("writes nothing outside the sandbox's own seat dirs", () => {
		runOn(seat(".claude2"), "alice", [
			"claim",
			inRepo("docs/seat.md"),
			"alice",
		]);
		runOn(seat(".claude3"), "bob", ["claim", inRepo("docs/seat.md"), "bob"]);

		expect(fs.readdirSync(path.dirname(sb.home)).sort()).toEqual([
			".claude",
			".claude2",
			".claude3",
		]);
		for (const s of [".claude2", ".claude3"])
			expect(fs.existsSync(path.join(seat(s), "projects"))).toBe(false);
		expect(fs.existsSync(path.join(sb.home, "projects"))).toBe(true);
	});
});

describe("wait: one call waits on an issue claim (#540)", () => {
	const waitAs = (
		sid: string,
		args: string[],
		extraEnv: Record<string, string> = {},
	) => {
		const child = keptSpawn("concurrent").spawn(
			process.execPath,
			[SCRIPT, "wait", ...args],
			{
				cwd: sb.repo,
				env: {
					...process.env,
					CLAUDE_CODE_SESSION_ID: sid,
					WFC_ARBITER_WAIT_POLL_S: "0.05",
					...extraEnv,
				},
			},
		);
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (d) => {
			stdout += d;
		});
		child.stderr.on("data", (d) => {
			stderr += d;
		});
		const done = new Promise<{
			status: number | null;
			stdout: string;
			stderr: string;
		}>((resolve) =>
			child.on("close", (status) => resolve({ status, stdout, stderr })),
		);
		return { child, done };
	};

	const wantOf = (sid: string) =>
		cli(["list"], { CLAUDE_CODE_SESSION_ID: sid })
			.stdout.split("\n")
			.find((l) => l.startsWith(`WAITING  ${sid} wants `)) ?? null;

	const started = (sid: string) =>
		waitUntil(`${sid}'s wait to be listed`, () => wantOf(sid));

	const aliceHolds = () => {
		const alice = live(sb, "alice");
		expect(store.claimIssue(540, alice).status).toBe("claimed");
		live(sb, "bob");
		return alice;
	};

	it("waits out a full non-blocking stdout pipe, keeping its verdict and its exit code (#1635)", () => {
		live(sb, "bob");
		const preload = path.join(sb.dir, "touch-stdout.js");
		fs.writeFileSync(preload, "process.stdout;\n");
		const seen = throughFullPipe(
			1,
			["--require", preload, SCRIPT, "wait", "540", "30"],
			{ cwd: sb.repo, env: { ...process.env, CLAUDE_CODE_SESSION_ID: "bob" } },
		);
		expect(seen).toMatch(/^NOT-HELD {2}issue #540 .*\nexit 4\n$/s);
	});

	it("exits CEILING naming the holder, and drops its want", async () => {
		aliceHolds();
		const r = await waitAs("bob", ["540", "0.3"]).done;
		expect(r.stdout).toMatch(/^CEILING {2}issue #540 — still held by alice/);
		expect(r.status).toBe(5);
		expect(wantOf("bob")).toBeNull();
	});

	it("names the holder at CEILING from the sessions registry when the oracle cannot be read (#3557)", async () => {
		aliceHolds();
		registerSession(sb, "alice", process.ppid, { name: "Wayfinder 1162" });
		const bin = writeOracle(path.join(sb.dir, "bin", "claude"), { exit: 3 });
		const r = await waitAs("bob", ["540", "0.3"], {
			WFC_CLAUDE_BIN: bin,
		}).done;
		expect(r.stdout).toMatch(
			/^CEILING .*still held by Wayfinder 1162 \(id alice/m,
		);
	});

	it("shows its want under `list` while it runs, and drops it when killed", async () => {
		aliceHolds();
		const w = waitAs("bob", ["540", "30"]);
		await started("bob");
		expect(wantOf("bob")).toMatch(/wants issue #540, claimed by alice/);
		w.child.kill("SIGTERM");
		expect((await w.done).status).toBe(143);
		expect(wantOf("bob")).toBeNull();
	});

	it("waits on the issue-claim register for a bare issue number", async () => {
		const alice = live(sb, "alice");
		store.claimIssue(540, alice);
		const bob = live(sb, "bob");
		store.claimIssue(540, bob);
		const w = waitAs("bob", ["540", "30"]);
		await started("bob");
		expect(wantOf("bob")).toMatch(/wants issue #540, claimed by alice/);
		store.releaseIssue(540, alice);
		const r = await w.done;
		expect(r.stdout).toMatch(/^RELEASED {2}issue #540/);
		expect(r.status).toBe(0);
		expect(wantOf("bob")).toBeNull();
	});

	it("exits NOT-HELD for an issue nobody else claims", async () => {
		live(sb, "bob");
		const r = await waitAs("bob", ["540", "30"]).done;
		expect(r.stdout).toMatch(/^NOT-HELD {2}issue #540/);
		expect(r.status).toBe(4);
	});

	describe("HOLDER-ENDED and DEADLOCK (#542)", () => {
		const calls = () => path.join(sb.dir, "oracle-calls");
		const oracleSays = (aliceState: string, others = ["bob"], exit = 0) => {
			const rows = [
				buildListedRow({ sessionId: "alice", state: aliceState }),
				...others.map((sessionId) => buildListedRow({ sessionId })),
			];
			const bin = writeOracle(
				path.join(sb.dir, "claude-542"),
				exit ? { exit, rows } : rows,
				calls(),
			);
			return { WFC_CLAUDE_BIN: bin, WFC_ORACLE_CACHE: "0" };
		};
		const aliceEnded = () => oracleSays("done");
		const oracleReads = () =>
			fs.existsSync(calls())
				? fs.readFileSync(calls(), "utf8").split("\n").filter(Boolean).length
				: 0;

		it("exits HOLDER-ENDED for an issue, saying its claim is stale", async () => {
			store.claimIssue(540, live(sb, "alice"));
			live(sb, "bob");
			const r = await waitAs("bob", ["540", "30"], aliceEnded()).done;
			expect(r.stdout).toMatch(/^HOLDER-ENDED {2}issue #540 — .*stale/);
			expect(r.status).toBe(6);
			expect(wantOf("bob")).toBeNull();
		});

		it("waits on to CEILING, never HOLDER-ENDED, where the oracle refuses — and says so", async () => {
			aliceHolds();
			const r = await waitAs(
				"bob",
				["540", "0.5"],
				oracleSays("done", ["bob"], 3),
			).done;
			expect(r.stdout).toMatch(/^CEILING {2}issue #540/);
			expect(r.stdout).toContain("Whether its session has ended is UNKNOWN");
			expect(r.status).toBe(5);
		});

		it("reads the oracle once, not once a poll, inside 30 s", async () => {
			aliceHolds();
			const r = await waitAs("bob", ["540", "0.6"], oracleSays("working")).done;
			expect(r.status).toBe(5);
			expect(oracleReads()).toBe(1);
		});

		it("starts one listing between three staggered waiters inside one TTL", async () => {
			aliceHolds();
			live(sb, "carol");
			live(sb, "dave");
			const env = {
				...oracleSays("working", ["bob", "carol", "dave"]),
				WFC_ORACLE_CACHE: "1",
			};
			const first = waitAs("bob", ["540", "2"], env);
			const published = () =>
				readFresh(buildOracleKey(env.WFC_CLAUDE_BIN)) !== null;
			await waitUntil("the oracle listing to publish", () => published());
			const later = ["carol", "dave"].map(
				(sid) => waitAs(sid, ["540", "1"], env).done,
			);
			const runs = await Promise.all([first.done, ...later]);
			for (const r of runs) {
				expect(r.status).toBe(5);
				expect(r.stdout).not.toContain("UNKNOWN");
			}
			expect(oracleReads()).toBe(1);
		});

		it("confirms a shared reading's HOLDER-ENDED with a fresh one before firing", async () => {
			aliceHolds();
			const env = {
				...oracleSays("working"),
				WFC_ORACLE_CACHE: "1",
			};
			writeOracleCache(
				buildOracleKey(env.WFC_CLAUDE_BIN),
				JSON.stringify([
					{ sessionId: "alice", kind: "background", state: "done" },
					{ sessionId: "bob" },
				]),
			);
			const r = await waitAs("bob", ["540", "0.6"], env).done;
			expect(r.stdout).toMatch(/^CEILING {2}issue #540/);
			expect(r.status).toBe(5);
			expect(oracleReads()).toBe(1);
		});

		it("exits DEADLOCK through an issue want, naming both sessions", async () => {
			const alice = live(sb, "alice");
			store.claimIssue(540, alice);
			const bob = live(sb, "bob");
			store.claimIssue(541, bob);
			store.recordWant("issue #541", alice);
			const r = await waitAs("bob", ["540", "30"]).done;
			expect(r.stdout).toMatch(
				/^DEADLOCK {2}issue #540 — bob wants issue #540 -> alice wants issue #541/,
			);
			expect(r.stdout).toContain("release-issue <n>");
			expect(r.status).toBe(7);
			expect(wantOf("bob")).toBeNull();
		});
	});

	it.each(["soon", "0", "Infinity"])(
		"refuses a ceiling of %s, which would not bound the wait, printing the wait usage",
		async (ceiling) => {
			live(sb, "bob");
			const r = await waitAs("bob", ["540", ceiling]).done;
			expect(r.stderr).toContain("usage: session-arbiter.js wait");
			expect(r.stdout).toBe("");
			expect(r.status).toBe(2);
		},
	);
});
