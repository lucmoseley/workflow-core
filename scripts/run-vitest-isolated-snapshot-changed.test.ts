// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { present } from "./lib/present-testkit.ts";
import { buildManifestText } from "./lib/read-edges-render.js";
import { gitIn } from "./lib/repo-tree-testkit.ts";
import {
	buildReaders,
	dirtyCheckout,
	HEAD_TEXT,
	runSeeing,
} from "./lib/run-vitest-snapshot-testkit.ts";
import {
	fakeChild,
	isolateEach,
	qdir,
	WHOLE_SLOT_TESTS,
	wholeRepo,
	worktreeOf,
} from "./lib/run-vitest-testkit.ts";
import { readLaunch } from "./lib/suite-handoff.js";
import { EDGES_FILE } from "./lib/test-pass-marker.js";

isolateEach();

const buildRendered = () => ({
	...buildReaders(),
	[EDGES_FILE]: ["manifest.test.ts"],
});

function renderBroke(): never {
	throw new Error("render broke");
}

function spawnSeen() {
	const spawned = {
		cwd: "",
		argv: [] as string[],
		spawnFn: (_bin: string, a: string[], opts: { cwd: string }) => {
			spawned.cwd = opts.cwd;
			spawned.argv = a;
			return fakeChild({ code: 0 });
		},
	};
	return spawned;
}

describe("`--isolated`, which runs against a frozen tree (mantahostels#2169)", () => {
	describe("the default's base and the run's selection (mantahostels#3208)", () => {
		describe("with a session id, in a worktree built from a launch snapshot of the session's tree (#5717)", () => {
			describe("`npm run test:changed`, in the same snapshot (#1217)", () => {
				it("selects and reads every uncommitted file but a neighbour's held one, and stays admissible", async () => {
					const dir = dirtyCheckout();
					const { code, seen } = await runSeeing(dir, ["--changed"], {
						pid: 5413,
						sessionId: "mine",
						renderEdges: buildReaders,
					});
					expect(code).toBe(0);
					expect(seen.cwd).toBe(worktreeOf(dir, 5413));
					expect(seen.read("held.txt")).toBe(HEAD_TEXT);
					expect(seen.read("orphan.txt")).toBe("orphan\n");
					expect(present(readLaunch(seen.env).changedPaths).sort()).toEqual([
						"brand-new.test.ts",
						"gone.txt",
						"mine.txt",
						"orphan.txt",
					]);
					expect(readLaunch(seen.env).admissible).toBe(true);
					expect(readLaunch(seen.env).viaChanged).toBe(true);
					expect(fs.existsSync(worktreeOf(dir, 5413))).toBe(false);
				});

				it.each([
					["`--changed`", ["--changed"], 5431],
					["the touched default", [], 5432],
				])(
					"renders the snapshot's read edges once for %s, the manifest freshen's render serving its selection too (#7969)",
					async (_name, argv, pid) => {
						const dir = dirtyCheckout();
						const renderEdges = vi.fn(buildReaders);
						const spawned = spawnSeen();
						const { code } = await runSeeing(dir, argv, {
							pid,
							sessionId: "mine",
							renderEdges,
							spawnFn: spawned.spawnFn,
						});
						expect(code).toBe(0);
						expect(spawned.cwd).toBe(worktreeOf(dir, pid));
						expect(renderEdges).toHaveBeenCalledTimes(1);
					},
				);

				it("renders the selection's own read edges where the manifest freshen's render threw (#7969)", async () => {
					const dir = dirtyCheckout();
					const renderEdges = vi
						.fn(buildReaders)
						.mockImplementationOnce(renderBroke);
					const spawned = spawnSeen();
					const { code, err } = await runSeeing(dir, ["--changed"], {
						pid: 5433,
						sessionId: "mine",
						renderEdges,
						spawnFn: spawned.spawnFn,
					});
					expect(code).toBe(0);
					expect(err).toContain("the tree would not render: render broke");
					expect(renderEdges).toHaveBeenCalledTimes(2);
					expect(spawned.argv).toContain("mine.test.ts");
				});

				it("re-queues whole a queued run whose snapshot plan takes the whole slot (#2931)", async () => {
					const dir = wholeRepo(dirtyCheckout());
					const joined = vi.fn();
					const gateRead = vi
						.fn<(command: string, weight: unknown) => null>()
						.mockReturnValue(null);
					const { code, seen, err } = await runSeeing(
						dir,
						["--queue", "--changed"],
						{
							pid: 5420,
							sessionId: "mine",
							renderEdges: () =>
								joined.mock.calls.length === 0
									? buildReaders()
									: { ...buildReaders(), "mine.txt": WHOLE_SLOT_TESTS },
							queueDir: qdir(),
							queueFs: { ...fs, writeFileSync: joined },
							gateRead,
						},
					);
					expect(code).toBe(0);
					expect(joined).toHaveBeenCalledTimes(2);
					expect(gateRead.mock.calls.at(0)?.[1]).toMatchObject({
						wholeSlot: false,
					});
					expect(gateRead.mock.calls.at(-1)?.[1]).toMatchObject({
						wholeSlot: true,
					});
					expect(err).toContain("joining the queue again, whole");
					expect(seen.cwd).toBe(worktreeOf(dir, 5420));
					expect(readLaunch(seen.env)).toMatchObject({ wholeSlot: true });
				});

				it.each([
					{ copy: "stale", text: "stale\n", reader: "manifest.test.ts" },
					{
						copy: "current",
						text: buildManifestText(buildRendered()),
						reader: "mine.test.ts",
					},
				])(
					"holds the render in the snapshot's manifest before planning, so the run selects its readers, and leaves the working tree's $copy copy byte-identical (#1860, #8754)",
					async ({ text, reader }) => {
						const dir = dirtyCheckout();
						fs.mkdirSync(path.join(dir, "docs"));
						fs.writeFileSync(path.join(dir, EDGES_FILE), text);
						gitIn(dir, "add", EDGES_FILE);
						gitIn(dir, "commit", "-q", "-m", "manifest");
						const argv: string[][] = [];
						let snapshotCopy = "";
						await runSeeing(dir, ["--changed"], {
							pid: 5419,
							sessionId: "mine",
							renderEdges: buildRendered,
							spawnFn: (_bin: string, a: string[], opts: { cwd: string }) => {
								argv.push(a);
								snapshotCopy = fs.readFileSync(
									path.join(opts.cwd, EDGES_FILE),
									"utf8",
								);
								return fakeChild({ code: 0 });
							},
						});
						expect(snapshotCopy).toBe(buildManifestText(buildRendered()));
						expect(fs.readFileSync(path.join(dir, EDGES_FILE), "utf8")).toBe(
							text,
						);
						expect(argv[0]).toContain(reader);
					},
				);

				it("selects the test that only lists a new file's directory, though the session's write ledger does not list that file (#8754)", async () => {
					const dir = dirtyCheckout({ linked: true });
					fs.mkdirSync(path.join(dir, "notes"));
					fs.writeFileSync(path.join(dir, "notes", "old.md"), "old\n");
					fs.writeFileSync(
						path.join(dir, "listing.test.ts"),
						'fs.readdirSync(path.join(__dirname, "notes"));\n',
					);
					gitIn(dir, "add", "notes/old.md", "listing.test.ts");
					gitIn(dir, "commit", "-q", "-m", "a listing reader");
					fs.writeFileSync(path.join(dir, "notes", "new.md"), "new\n");
					const argv: string[][] = [];
					await runSeeing(dir, ["--changed"], {
						pid: 8754,
						sessionId: "mine",
						renderEdges: undefined,
						spawnFn: (_bin: string, a: string[]) => {
							argv.push(a);
							return fakeChild({ code: 0 });
						},
					});
					expect(argv[0]).toContain("listing.test.ts");
				});
			});
		});
	});
});
