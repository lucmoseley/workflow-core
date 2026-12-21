// @vitest-environment node
// #7725

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { buildListedRow, buildUnrecordedRow } from "./lib/agents-stop-fake.ts";
import {
	buildArbiterCli,
	freshSandbox,
	live,
	registerSession,
	store,
	writeOracle,
} from "./lib/arbiter-testkit.ts";
import { AS_ROOT } from "./lib/as-root-testkit.ts";
import { coreFile } from "./lib/core-path-testkit.ts";

const sb = freshSandbox();
const { cli, readListing: out, inRepo } = buildArbiterCli(sb);

describe("list tells an ENDED holder from a running one", () => {
	const rel = "docs/doc-map.md";
	const claudeBin = () => path.join(sb.dir, "bin", "claude");

	const fakeClaude = (state: string) =>
		writeOracle(claudeBin(), [
			state === "failed" || state === "stopped"
				? buildUnrecordedRow({ sessionId: "alice", kind: "background", state })
				: buildListedRow({ sessionId: "alice", state }),
			buildListedRow({ sessionId: "bob" }),
		]);

	const listAs = (sid: string) =>
		cli(["list"], {
			CLAUDE_CODE_SESSION_ID: sid,
			WFC_CLAUDE_BIN: claudeBin(),
		});

	beforeEach(() => {
		store.acquire(rel, live(sb, "alice"));
		live(sb, "bob");
	});

	it.each(["done", "failed", "stopped"])(
		"labels a holder the oracle calls %s as ENDED",
		(state) => {
			fakeClaude(state);
			expect(listAs("bob").stdout).toMatch(/ENDED.*docs\/doc-map\.md/);
		},
	);

	it("still says HELD for a holder the oracle calls working", () => {
		fakeClaude("working");
		expect(listAs("bob").stdout).toMatch(/HELD .*docs\/doc-map\.md/);
	});

	it("keeps the ENDED row in the default view and hides nothing", () => {
		fakeClaude("failed");
		const printed = listAs("bob").stdout;
		expect(printed).toContain("docs/doc-map.md");
		expect(printed).not.toContain("stale claim(s) hidden");
	});

	it("falls back to HELD where the oracle refuses", () => {
		writeOracle(claudeBin(), { exit: 3 });
		expect(listAs("bob").stdout).toMatch(/HELD .*docs\/doc-map\.md/);
	});
});

describe("list", () => {
	it("marks a live holder HELD and a dead one STALE under --all", () => {
		registerSession(sb, "alice", process.pid);
		store.acquire("docs/a-live.md", store.identify("alice"));
		store.acquire("docs/b-dead.md", {
			sessionId: "gone",
			pid: 4_194_303,
			procStart: "1",
			durable: true,
		});
		const printed = out(["list", "--all"]);
		expect(printed).toMatch(/HELD .*docs\/a-live\.md/);
		expect(printed).toMatch(/STALE.*docs\/b-dead\.md/);
	});

	describe("the default view is live claims only (mantahostels#1814)", () => {
		const bothKinds = () => {
			registerSession(sb, "alice", process.pid);
			store.acquire("docs/a-live.md", store.identify("alice"));
			store.acquire("docs/b-dead.md", {
				sessionId: "gone",
				pid: 4_194_303,
				procStart: "1",
				durable: true,
			});
		};

		it("keeps the HELD rows and drops the STALE ones", () => {
			bothKinds();
			const printed = out(["list"]);
			expect(printed).toMatch(/HELD .*docs\/a-live\.md/);
			expect(printed).not.toContain("STALE");
			expect(printed).not.toContain("docs/b-dead.md");
		});

		it("counts what it hid and names the flag that shows it (mantahostels#174)", () => {
			bothKinds();
			expect(out(["list"])).toContain(
				`1 stale claim(s) hidden — node ${coreFile("scripts/session-arbiter.js")} list --all`,
			);
		});

		it.skipIf(AS_ROOT)(
			"warns that a STALE row may be live when the registry will not open",
			() => {
				bothKinds();
				const dir = store.paths.sessionsDir();
				fs.chmodSync(dir, 0o000);
				try {
					const printed = out(["list"]);
					expect(printed).toContain("The sessions registry could not be read");
					expect(printed).toContain("may be a live holder resumed");
					expect(
						printed.split("The sessions registry could not be read"),
					).toHaveLength(2);
					expect(printed.indexOf("stale claim(s) hidden")).toBeLessThan(
						printed.indexOf("The sessions registry could not be read"),
					);
				} finally {
					fs.chmodSync(dir, 0o755);
				}
			},
		);

		it.skipIf(AS_ROOT)("warns under --all too, which hides nothing", () => {
			bothKinds();
			const dir = store.paths.sessionsDir();
			fs.chmodSync(dir, 0o000);
			try {
				const printed = out(["list", "--all"]);
				expect(printed).toContain("The sessions registry could not be read");
				expect(printed).not.toContain("stale claim(s) hidden");
			} finally {
				fs.chmodSync(dir, 0o755);
			}
		});

		it("says nothing about it when the registry opens", () => {
			bothKinds();
			expect(out(["list"])).not.toContain(
				"The sessions registry could not be read",
			);
		});

		it("says nothing about hiding when every claim is live", () => {
			registerSession(sb, "alice", process.pid);
			store.acquire("docs/a-live.md", store.identify("alice"));
			expect(out(["list"])).not.toContain("hidden");
		});

		it("does not call a store of stale claims empty", () => {
			store.acquire("docs/b-dead.md", {
				sessionId: "gone",
				pid: 4_194_303,
				procStart: "1",
				durable: true,
			});
			const printed = out(["list"]);
			expect(printed).not.toContain("No files are claimed.\n");
			expect(printed).toContain("No files are claimed by a live session.");
			expect(printed).toContain("1 stale claim(s) hidden");
		});

		it("keeps the ONE REGION marker on a live region claim", () => {
			registerSession(sb, "alice", process.pid);
			store.acquire(
				store.subjectFor("docs/doc-map.md", "B7"),
				store.identify("alice"),
			);
			store.acquire("docs/b-dead.md", {
				sessionId: "gone",
				pid: 4_194_303,
				procStart: "1",
				durable: true,
			});
			expect(out(["list"])).toContain("ONE REGION (B7)");
		});

		it("keeps an unreadable lock row — unreadable is not dead", () => {
			bothKinds();
			fs.writeFileSync(
				path.join(store.paths.locksDir(), "garbage.json"),
				"not json at all",
			);
			expect(out(["list"])).toContain("?????");
		});

		it("refuses a mistyped flag, naming it and the usage, rather than answering narrowly", () => {
			bothKinds();
			const r = cli(["list", "--al"]);
			expect(r.status).toBe(2);
			expect(r.stdout).toBe("");
			expect(r.stderr).toMatch(
				/^unknown flag: --al\n\nusage: session-arbiter\.js list \[--all\]/,
			);
		});

		it("exits 0 with or without the flag", () => {
			bothKinds();
			expect(cli(["list"]).status).toBe(0);
			expect(cli(["list", "--all"]).status).toBe(0);
		});
	});

	it("marks a RESUMED holder HELD, not STALE (mantahostels#359)", () => {
		registerSession(sb, "resumed", process.pid);
		store.acquire("docs/b-dead.md", {
			sessionId: "resumed",
			pid: 4_194_303,
			procStart: "1",
			durable: true,
		});
		expect(out(["list"])).toMatch(/HELD .*docs\/b-dead\.md/);
	});

	it("says so when nothing is claimed", () => {
		expect(out(["list"])).toContain("No files are claimed.");
	});

	it.skipIf(AS_ROOT)(
		"refuses to call an unreadable store empty (mantahostels#174)",
		() => {
			registerSession(sb, "alice", process.pid);
			store.acquire("docs/a-live.md", store.identify("alice"));
			fs.chmodSync(store.paths.locksDir(), 0o000);
			try {
				const r = cli(["list"]);
				expect(r.status).toBe(1);
				expect(r.stdout).not.toContain("No files are claimed.");
				expect(r.stderr).toMatch(/could not read the lock store/);
			} finally {
				fs.chmodSync(store.paths.locksDir(), 0o755);
			}
		},
	);
});

describe("naming a holder by its session name, not its id (mantahostels#1196)", () => {
	const rel = "docs/doc-map.md";
	const claudeBin = () => path.join(sb.dir, "bin", "claude");
	const calls = () => path.join(sb.dir, "claude-calls");

	type Named = [sessionId: string, name?: string];
	const rowsOf = (agents: Named[]) =>
		agents.map(([sessionId, name]) =>
			name
				? buildListedRow({ sessionId, name })
				: buildUnrecordedRow({ sessionId }),
		);
	const fakeClaude = (agents: Named[]) =>
		writeOracle(claudeBin(), rowsOf(agents), calls());
	const failClaude = (agents: Named[] = []) =>
		writeOracle(claudeBin(), { exit: 3, rows: rowsOf(agents) }, calls());

	const oracleCalls = () =>
		fs.existsSync(calls())
			? fs.readFileSync(calls(), "utf8").split("\n").filter(Boolean).length
			: 0;

	const runAs = (args: string[], sid: string) =>
		cli(args, { CLAUDE_CODE_SESSION_ID: sid, WFC_CLAUDE_BIN: claudeBin() });

	beforeEach(() => {
		const alice = live(sb, "alice");
		store.acquire(rel, alice);
		live(sb, "bob");
	});

	it("names the holder in a claim warning, keeping the id beside it", () => {
		fakeClaude([
			["alice", "Wayfinder 1162"],
			["bob", "Implement 1104"],
		]);
		const r = runAs(["claim", inRepo(rel)], "bob");
		expect(r.status).toBe(3);
		expect(r.stderr).toContain("Wayfinder 1162");
		expect(r.stderr).toContain("alice");
	});

	it("renders the holder in full: name, id, pid and claimed-at (mantahostels#2452)", () => {
		fakeClaude([
			["alice", "Wayfinder 1162"],
			["bob", "Implement 1104"],
		]);
		const r = runAs(["claim", inRepo(rel)], "bob");
		expect(r.status).toBe(3);
		expect(r.stderr).toMatch(
			/Wayfinder 1162 \(id alice, pid \d+\) since \d{4}-\d{2}-\d{2}T/,
		);
	});

	it("names the holder in list", () => {
		fakeClaude([
			["alice", "Wayfinder 1162"],
			["bob", "Implement 1104"],
		]);
		const r = runAs(["list"], "bob");
		expect(r.stdout).toMatch(/HELD .*docs\/doc-map\.md.*Wayfinder 1162/);
	});

	it("names the holder from the sessions registry when the oracle cannot be read (#3557)", () => {
		registerSession(sb, "alice", process.ppid, { name: "Wayfinder 1162" });
		failClaude();
		const r = runAs(["claim", inRepo(rel)], "bob");
		expect(r.status).toBe(3);
		expect(r.stderr).toMatch(/Wayfinder 1162 \(id alice, pid \d+\)/);
	});

	it("names the holder from the sessions registry on the hook path, still with no oracle call", () => {
		registerSession(sb, "alice", process.ppid, { name: "Wayfinder 1162" });
		fakeClaude([["alice", "Wayfinder 1162"]]);
		const r = runAs(["check", inRepo(rel), "bob"], "bob");
		expect(r.stdout).toContain("Wayfinder 1162 (id alice");
		expect(oracleCalls()).toBe(0);
	});

	it("names the holder in list from the sessions registry when the oracle cannot be read", () => {
		registerSession(sb, "alice", process.ppid, { name: "Wayfinder 1162" });
		failClaude();
		const r = runAs(["list"], "bob");
		expect(r.stdout).toMatch(/HELD .*docs\/doc-map\.md.*Wayfinder 1162/);
	});

	it("names the claimant in issue-claims from the sessions registry", () => {
		registerSession(sb, "alice", process.ppid, { name: "Wayfinder 1162" });
		failClaude();
		store.claimIssue(645, store.identify("alice"));
		expect(runAs(["issue-claims"], "bob").stdout).toMatch(
			/^#645\tWayfinder 1162 \(id alice\)\tsince /m,
		);
	});

	it("falls back to the bare id when neither the oracle nor the registry names it", () => {
		failClaude([
			["alice", "Wayfinder 1162"],
			["bob", "Implement 1104"],
		]);
		const r = runAs(["claim", inRepo(rel)], "bob");
		expect(r.status).toBe(3);
		expect(r.stderr).toContain("alice");
		expect(r.stderr).not.toContain("Wayfinder 1162");
	});

	it("falls back to the bare id for a holder the oracle lists without a name", () => {
		fakeClaude([["alice"], ["bob"]]);
		const r = runAs(["claim", inRepo(rel)], "bob");
		expect(r.stderr).toContain("alice");
	});

	it("reads the oracle once per process, however many holders it names", () => {
		fakeClaude([
			["alice", "Wayfinder 1162"],
			["bob", "Implement 1104"],
		]);
		store.acquire("docs/operating-manual.md", live(sb, "alice"));
		const r = runAs(["list"], "bob");
		expect(r.stdout).toContain("Wayfinder 1162");
		expect(oracleCalls()).toBe(1);
	});

	it("makes NO oracle call on the hook path, which mantahostels#411 bars it from", () => {
		fakeClaude([["alice", "Wayfinder 1162"]]);
		const r = runAs(["check", inRepo(rel), "bob"], "bob");
		expect(r.stdout).toContain("also held by session");
		expect(r.stdout).toContain("alice");
		expect(oracleCalls()).toBe(0);
	});
});
