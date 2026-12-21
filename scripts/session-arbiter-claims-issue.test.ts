// @vitest-environment node
// #7725

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildListedRow } from "./lib/agents-stop-fake.ts";
import {
	buildArbiterCli,
	freshSandbox,
	proc,
	registerSession,
	store,
	writeOracle,
} from "./lib/arbiter-testkit.ts";
import { AS_ROOT } from "./lib/as-root-testkit.ts";

const sb = freshSandbox();
const { cli, readListing: out, inRepo } = buildArbiterCli(sb);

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
