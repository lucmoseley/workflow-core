// @vitest-environment node
// #7725

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import {
	buildArbiterCli,
	buildSeededRepo,
	commitAll,
	freshSandbox,
	live,
	readLockedPaths,
	registerSession,
	store,
} from "./lib/arbiter-testkit.ts";

const sb = freshSandbox();
const { cli, readListing: out, inRepo } = buildArbiterCli(sb);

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
