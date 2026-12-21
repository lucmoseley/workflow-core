// @vitest-environment node
// #7725

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import {
	buildArbiterCli,
	freshSandbox,
	gitRepo,
	readLockedPaths,
	registerSession,
	store,
} from "./lib/arbiter-testkit.ts";

const sb = freshSandbox();
const { cli, readListing: out, inRepo } = buildArbiterCli(sb);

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
