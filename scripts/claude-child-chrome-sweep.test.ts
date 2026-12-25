// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readProcStartOf } from "./lib/arbiter-proc.js";
import {
	ago,
	CLOSE_ID,
	childDirFixture,
	close,
	closeStoreFixture,
	GROUP_8,
	HOUR_MS,
	line,
	NOW,
	openDesktop,
	readClosedLog,
	readStoredRecord,
	recordAt,
	store,
	TAB_8,
	writeRecordFile,
} from "./lib/claude-child-testkit.ts";
import { keptSpawn } from "./lib/kept-spawn.js";

childDirFixture();

describe("chrome-close", () => {
	closeStoreFixture();

	describe("--sweep", () => {
		it("closes a record whose launcher is dead, by sweep, stamping the sweep", () => {
			writeRecordFile({ tabs: [TAB_8] });
			const r = close(["--sweep"], openDesktop().env);
			expect(r.status).toBe(0);
			expect(line(r).swept).toEqual([
				expect.objectContaining({ sessionId: CLOSE_ID, outcome: "closed" }),
			]);
			expect(readClosedLog()[0]).toMatchObject({ by: "sweep" });
			expect(
				Date.parse(
					fs.readFileSync(path.join(store(), "last-sweep"), "utf8").trim(),
				),
			).not.toBeNaN();
		});

		it.each([
			["a held record within its 2 h", () => ({ heldSince: NOW }), "held"],
			[
				"a record whose launcher still runs",
				() => ({
					launcherPid: process.pid,
					launcherStart: readProcStartOf(process.pid),
				}),
				"launcher",
			],
			[
				"a record whose Chrome could not be read within the hour",
				() => ({
					lastReason: "unread",
					lastAttemptAt: NOW,
				}),
				"could not be read",
			],
			[
				"a record whose close failed with no text within 6 h",
				() => ({
					attempts: 1,
					lastReason: "",
					lastAttemptAt: NOW,
				}),
				"failed within 6 h",
			],
		])("skips %s", (_, over, why) => {
			writeRecordFile(over());
			const r = close(["--sweep"]);
			expect(line(r).skipped).toEqual([
				{ sessionId: CLOSE_ID, why: expect.stringContaining(why) },
			]);
			expect(fs.existsSync(recordAt())).toBe(true);
		});

		it("leaves a failed record 6 h, then closes it", () => {
			const buildFailed = (since: number) => ({
				attempts: 1,
				lastReason: "Chrome kept the group",
				lastAttemptAt: ago(since),
				tabs: [TAB_8],
			});
			writeRecordFile(buildFailed(HOUR_MS));
			expect(line(close(["--sweep"])).skipped).toEqual([
				{
					sessionId: CLOSE_ID,
					why: expect.stringContaining("failed within 6 h"),
				},
			]);
			writeRecordFile(buildFailed(6 * HOUR_MS + 1));
			expect(line(close(["--sweep"], openDesktop().env)).swept).toEqual([
				expect.objectContaining({ sessionId: CLOSE_ID, outcome: "closed" }),
			]);
		});

		it("gives a failing record up only once 12 h have passed since its first failure", () => {
			writeRecordFile({ tabs: [TAB_8] });
			const { env } = openDesktop({ groups: [{ ...GROUP_8, isStuck: true }] });
			const age = () => {
				const r = readStoredRecord(CLOSE_ID);
				for (const k of ["startedAt", "lastAttemptAt"])
					r[k] = new Date(Date.parse(r[k]) - 6 * HOUR_MS - 1).toISOString();
				fs.writeFileSync(recordAt(), JSON.stringify(r));
			};
			const outcomes = () =>
				line(close(["--sweep"], env)).swept.map(
					(s: { outcome: string }) => s.outcome,
				);
			expect(outcomes()).toEqual(["failed"]);
			expect(outcomes()).toEqual([]);
			age();
			expect(outcomes()).toEqual(["failed"]);
			expect(outcomes()).toEqual([]);
			expect(fs.existsSync(recordAt())).toBe(true);
			age();
			expect(outcomes()).toEqual(["given-up"]);
			expect(
				JSON.parse(
					fs.readFileSync(
						path.join(store(), "given-up", `${CLOSE_ID}.json`),
						"utf8",
					),
				),
			).toMatchObject({ attempts: 3 });
		});

		it("sweeps a held record past its 2 h", () => {
			writeRecordFile({
				heldSince: ago(3 * HOUR_MS),
			});
			expect(line(close(["--sweep"])).swept).toHaveLength(1);
			expect(fs.existsSync(recordAt())).toBe(false);
		});

		it("skips a record another closer holds", () => {
			writeRecordFile();
			const holder = keptSpawn("concurrent").spawn(
				process.execPath,
				["-e", "setTimeout(() => {}, 20000)", "claude-child.js"],
				{ stdio: "ignore" },
			);
			try {
				fs.writeFileSync(
					path.join(store(), `${CLOSE_ID}.lock`),
					JSON.stringify({ pid: holder.pid }),
				);
				const r = close(["--sweep"]);
				expect(line(r).skipped).toEqual([
					{ sessionId: CLOSE_ID, why: expect.stringContaining("closer") },
				]);
			} finally {
				holder.kill("SIGKILL");
			}
		});
	});
});
