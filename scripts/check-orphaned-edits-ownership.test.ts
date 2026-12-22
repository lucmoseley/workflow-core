// @vitest-environment node

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildAgentsBranch } from "./lib/agents-stop-fake.ts";
import {
	buildLockRecord,
	DEAD,
	proc,
	putLock,
	registerSession,
	store,
} from "./lib/arbiter-testkit.ts";
import { AS_ROOT } from "./lib/as-root-testkit.ts";
import { writeClaudeStub } from "./lib/claude-stub.ts";
import {
	dirty,
	fakeClaude,
	orphanedEditsFixture,
	readFilings,
	run,
	sb,
} from "./lib/orphaned-edits-testkit.ts";

orphanedEditsFixture();

describe("check-orphaned-edits", () => {
	describe("a live session's ownership excludes the file", () => {
		it("by a live claim", async () => {
			dirty("docs/b.md", 30);
			fs.mkdirSync(store.paths.locksDir(), { recursive: true });
			const rec = buildLockRecord({
				path: "docs/b.md",
				sessionId: "holder",
				pid: process.pid,
				procStart: proc.readProcStartOf(process.pid),
			});
			const name = `${createHash("sha256").update("docs/b.md").digest("hex").slice(0, 16)}.json`;
			fs.writeFileSync(
				path.join(store.paths.locksDir(), name),
				JSON.stringify(rec),
			);

			expect((await run()).out).not.toContain("ORPHANED-EDIT");
		});

		it("by a claim whose holder's pid is dead but whose session the registry shows resumed (#4902)", async () => {
			dirty("docs/b.md", 30);
			registerSession(sb, "holder", process.pid);
			putLock("docs/b.md", { sessionId: "holder", ...DEAD });

			expect((await run()).out).not.toContain("ORPHANED-EDIT");
		});

		it("but not by a claim whose holder ended", async () => {
			dirty("docs/b.md", 30);
			putLock("docs/b.md", { sessionId: "holder", ...DEAD });

			expect((await run()).out).toContain("ORPHANED-EDIT");
		});

		it("by a live session's observation", async () => {
			dirty("a.txt", 30);
			fakeClaude("watcher");
			const file = store.paths.observation("a.txt", "watcher");
			fs.mkdirSync(path.dirname(file), { recursive: true });
			fs.writeFileSync(
				file,
				JSON.stringify({
					path: "a.txt",
					sessionId: "watcher",
					obsId: "o1",
					blob: null,
					at: new Date().toISOString(),
				}),
			);

			expect((await run()).out).not.toContain("ORPHANED-EDIT");
		});

		it("by a live session's write ledger", async () => {
			dirty("a.txt", 30);
			fakeClaude("writer");
			fs.mkdirSync(store.paths.writesDir(), { recursive: true });
			fs.writeFileSync(store.paths.ledger("writer"), "a.txt\n");

			expect((await run()).out).not.toContain("ORPHANED-EDIT");
		});

		it("but not by the ledger of a session the oracle does not list", async () => {
			dirty("a.txt", 30);
			fakeClaude("someone-else");
			fs.mkdirSync(store.paths.writesDir(), { recursive: true });
			fs.writeFileSync(store.paths.ledger("writer"), "a.txt\n");

			expect((await run()).out).toContain("ORPHANED-EDIT (1)");
		});
	});

	it("reports nothing where liveness cannot be read", async () => {
		dirty("a.txt", 30);
		writeClaudeStub(path.join(sb.dir, "bin", "claude"), [
			buildAgentsBranch(null),
		]);

		const r = await run(["--json"]);
		expect(JSON.parse(r.stdout).outcome).toBe("SKIP");
		expect(readFilings()).toEqual([]);
	});

	describe("reports nothing where an ownership store will not read", () => {
		it.skipIf(AS_ROOT)("the lock store", async () => {
			dirty("a.txt", 30);
			fs.mkdirSync(store.paths.locksDir(), { recursive: true });
			fs.chmodSync(store.paths.locksDir(), 0o000);
			try {
				expect(JSON.parse((await run(["--json"])).stdout).outcome).toBe("SKIP");
			} finally {
				fs.chmodSync(store.paths.locksDir(), 0o755);
			}
			expect(readFilings()).toEqual([]);
		});

		it.skipIf(AS_ROOT)(
			"the sessions registry, behind a dead-pid claim (#4902)",
			async () => {
				dirty("docs/b.md", 30);
				putLock("docs/b.md", { sessionId: "holder", ...DEAD });
				fs.chmodSync(path.join(sb.home, "sessions"), 0o000);
				try {
					expect(JSON.parse((await run(["--json"])).stdout).outcome).toBe(
						"SKIP",
					);
				} finally {
					fs.chmodSync(path.join(sb.home, "sessions"), 0o755);
				}
				expect(readFilings()).toEqual([]);
			},
		);

		it.skipIf(AS_ROOT)("the observation store", async () => {
			dirty("a.txt", 30);
			fakeClaude("watcher");
			fs.mkdirSync(store.paths.observationsDir(), { recursive: true });
			fs.chmodSync(store.paths.observationsDir(), 0o000);
			try {
				expect(JSON.parse((await run(["--json"])).stdout).outcome).toBe("SKIP");
			} finally {
				fs.chmodSync(store.paths.observationsDir(), 0o755);
			}
			expect(readFilings()).toEqual([]);
		});

		it.skipIf(AS_ROOT)("a live session's write ledger", async () => {
			dirty("a.txt", 30);
			fakeClaude("writer");
			fs.mkdirSync(store.paths.writesDir(), { recursive: true });
			fs.writeFileSync(store.paths.ledger("writer"), "docs/b.md\n");
			fs.chmodSync(store.paths.ledger("writer"), 0o000);

			expect(JSON.parse((await run(["--json"])).stdout).outcome).toBe("SKIP");
			expect(readFilings()).toEqual([]);
		});
	});
});
