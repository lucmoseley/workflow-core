// @vitest-environment node
// #7725

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildListedRow } from "./lib/agents-stop-fake.ts";
import {
	freshSandbox,
	live,
	store,
	writeOracle,
} from "./lib/arbiter-testkit.ts";
import { readFresh, write as writeOracleCache } from "./lib/oracle-cache.js";
import { buildWaiters } from "./lib/session-arbiter-claims-testkit.ts";
import { waitUntil } from "./lib/wait-for.ts";

const sb = freshSandbox();
const buildOracleKey = (bin: string) =>
	JSON.stringify([bin, fs.realpathSync(sb.home)]);

describe("wait: one call waits on an issue claim (#540)", () => {
	const { waitAs, wantOf, aliceHolds } = buildWaiters(sb);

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
});
