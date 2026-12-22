// @vitest-environment node
// full-sweep-only: #5528

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { store } from "./lib/arbiter-testkit.ts";
import { AS_ROOT } from "./lib/as-root-testkit.ts";
import { buildPrintedAnswer, stubGhRoutes } from "./lib/gh-stub.ts";
import { runInProcessAsync } from "./lib/run-in-process.js";
import {
	blockedBy,
	buildMapRoutes,
	claimBy,
	emptyRepo,
	FRONTIER,
	fakeClaude,
	fakeGh,
	ghCalls,
	linkedWorktree,
	mapAsAlice,
	oracle,
	sb,
	subIssues,
	TASK,
} from "./lib/wayfinder-frontier-testkit.ts";

describe("wayfinder-frontier — the issues the frontier query may drop (mantahostels#702)", () => {
	describe("--map, the whole frontier query in one call (mantahostels#1145)", () => {
		it("prints the map's open, unblocked, unclaimed children in map order", async () => {
			fakeClaude(["alice"]);
			const gh = fakeGh(
				buildMapRoutes(1080, [
					[1145, "open"],
					[1114, "open"],
					[1086, "open"],
				]),
			);
			const r = await mapAsAlice(1080, gh);
			expect(r.status).toBe(0);
			expect(r.stdout).toBe("1145\n1114\n1086\n");
		});

		it("drops a child that already has an open blocker", async () => {
			fakeClaude(["alice"]);
			const routes = buildMapRoutes(1080, [
				[1145, "open"],
				[1114, "open"],
			]);
			routes[blockedBy(1114)] = [{ number: 1086, state: "open" }];
			const r = await mapAsAlice(1080, fakeGh(routes));
			expect(r.status).toBe(0);
			expect(r.stdout).toBe("1145\n");
		});

		it("keeps a child whose every blocker is closed", async () => {
			fakeClaude(["alice"]);
			const routes = buildMapRoutes(1080, [[1145, "open"]]);
			routes[blockedBy(1145)] = [{ number: 1086, state: "closed" }];
			expect((await mapAsAlice(1080, fakeGh(routes))).stdout).toBe("1145\n");
		});

		it("drops a closed child", async () => {
			fakeClaude(["alice"]);
			const gh = fakeGh(
				buildMapRoutes(1080, [
					[1145, "open"],
					[1114, "closed"],
				]),
			);
			expect((await mapAsAlice(1080, gh)).stdout).toBe("1145\n");
		});

		it("drops a child a live session holds a claim on", async () => {
			claimBy("bob", "1145");
			fakeClaude(["alice", "bob"]);
			const gh = fakeGh(
				buildMapRoutes(1080, [
					[1145, "open"],
					[1114, "open"],
				]),
			);
			expect((await mapAsAlice(1080, gh)).stdout).toBe("1114\n");
		});

		it("keeps a child assigned by a session that has finished (mantahostels#633)", async () => {
			claimBy("bob", "1145");
			fakeClaude(["alice"]);
			const gh = fakeGh(buildMapRoutes(1080, [[1145, "open"]]));
			expect((await mapAsAlice(1080, gh)).stdout).toBe("1145\n");
		});

		it("drops a kind:spec child and an unlabelled one, naming each on stderr (#579)", async () => {
			fakeClaude(["alice"]);
			const routes = buildMapRoutes(1080, [[1145, "open"]]);
			(routes[subIssues(1080)] as unknown[]).push(
				{ number: 412, state: "open", labels: [{ name: "kind:spec" }] },
				{ number: 483, state: "open", labels: [{ name: "takes:children" }] },
			);
			const r = await mapAsAlice(1080, fakeGh(routes));
			expect(r.status).toBe(0);
			expect(r.stdout).toBe("1145\n");
			expect(r.stderr).toMatch(/#412 is a kind:spec/);
			expect(r.stderr).toMatch(/#483 carries no wayfinder:<type> label/);
			const calls = ghCalls().join("\n");
			expect(calls).not.toContain(blockedBy(412));
			expect(calls).not.toMatch(/i412: issue/);
		});

		it("drops a build, which /implement takes, naming it on stderr, and keeps a grilling beside it (#7431)", async () => {
			fakeClaude(["alice"]);
			const routes = buildMapRoutes(1080, [[1145, "open"]]);
			(routes[subIssues(1080)] as { labels: unknown }[])[0].labels = [
				{ name: "wayfinder:grilling" },
			];
			(routes[subIssues(1080)] as unknown[]).push({
				number: 1146,
				state: "open",
				labels: [
					{ name: "wayfinder:task" },
					{ name: "kind:ticket" },
					{ name: "takes:implement" },
				],
			});
			const r = await mapAsAlice(1080, fakeGh(routes));
			expect(r.status).toBe(0);
			expect(r.stdout).toBe("1145\n");
			expect(r.stderr).toMatch(/#1146 is a build, which \/implement takes/);
			expect(ghCalls().join("\n")).not.toContain(blockedBy(1146));
		});

		it("keeps a decision-unblocking wayfinder:task that takes:wayfinder (#7431)", async () => {
			fakeClaude(["alice"]);
			const routes = buildMapRoutes(1080, [[1145, "open"]]);
			(routes[subIssues(1080)] as { labels: unknown }[])[0].labels = [
				{ name: "wayfinder:task" },
				{ name: "takes:wayfinder" },
			];
			const r = await mapAsAlice(1080, fakeGh(routes));
			expect(r.status).toBe(0);
			expect(r.stdout).toBe("1145\n");
			expect(r.stderr).not.toMatch(/#1145/);
		});

		it("names a kind:brief child as an expected drop, not a missing label (#579)", async () => {
			fakeClaude(["alice"]);
			const routes = buildMapRoutes(1080, [[1145, "open"]]);
			(routes[subIssues(1080)] as unknown[]).push({
				number: 509,
				state: "open",
				labels: [{ name: "kind:brief" }, { name: "takes:children" }],
			});
			const r = await mapAsAlice(1080, fakeGh(routes));
			expect(r.status).toBe(0);
			expect(r.stdout).toBe("1145\n");
			expect(r.stderr).toMatch(/#509 is a kind:brief/);
			expect(r.stderr).not.toMatch(/#509 carries no/);
		});

		it("is silent at exit 0 when every open child is untyped, bar the drop notes (#579)", async () => {
			fakeClaude(["alice"]);
			const gh = fakeGh({
				[subIssues(1080)]: [
					{ number: 412, state: "open", labels: [{ name: "kind:spec" }] },
				],
			});
			const r = await mapAsAlice(1080, gh);
			expect(r.status).toBe(0);
			expect(r.stdout).toBe("");
			expect(r.stderr).toMatch(/#412 is a kind:spec/);
		});

		it("keeps a nested map, whose wayfinder:map is a wayfinder label (#579)", async () => {
			fakeClaude(["alice"]);
			const routes = buildMapRoutes(1080, [[1145, "open"]]);
			(routes[subIssues(1080)] as { labels: unknown }[])[0].labels = [
				{ name: "wayfinder:map" },
			];
			const r = await mapAsAlice(1080, fakeGh(routes));
			expect(r.stdout).toBe("1145\n");
			expect(r.stderr).toBe("");
		});

		const gatedMap = (body: string) => {
			const routes = buildMapRoutes(1080, [
				[1145, "open"],
				[1114, "open"],
			]);
			routes[subIssues(1080)] = [
				{ number: 1145, state: "open", body, labels: TASK },
				{ number: 1114, state: "open", body: "", labels: TASK },
			];
			return routes;
		};

		it("drops a child gated until a date still ahead", async () => {
			fakeClaude(["alice"]);
			const gh = fakeGh(
				gatedMap("**Gated until:** 2099-01-01 — the corpus is not deep enough"),
			);
			const r = await mapAsAlice(1080, gh);
			expect(r.status).toBe(0);
			expect(r.stdout).toBe("1114\n");
		});

		it("keeps a child whose gate date has passed", async () => {
			fakeClaude(["alice"]);
			const gh = fakeGh(
				gatedMap("**Gated until:** 2020-01-01 — long since due"),
			);
			expect((await mapAsAlice(1080, gh)).stdout).toBe("1145\n1114\n");
		});

		it("gates nothing when a body carries both markers, and says so (mantahostels#1333)", async () => {
			fakeClaude(["alice"]);
			const gh = fakeGh(
				gatedMap(
					"**Gated until:** 2099-01-01 — not yet\n\n**Gated on:** the desk replies — abandon if: we ship without them",
				),
			);
			const r = await mapAsAlice(1080, gh);
			expect(r.status).toBe(0);
			expect(r.stdout).toBe("1145\n1114\n");
			expect(r.stderr).toMatch(/#1145 carries both/);
		});

		it("gates nothing on both markers even where the date has lapsed (mantahostels#1333)", async () => {
			fakeClaude(["alice"]);
			const gh = fakeGh(
				gatedMap(
					"**Gated until:** 2020-01-01 — long past\n\n**Gated on:** the desk replies — abandon if: we ship without them",
				),
			);
			expect((await mapAsAlice(1080, gh)).stdout).toBe("1145\n1114\n");
		});

		it("drops a child held by a condition gate (mantahostels#2706)", async () => {
			fakeClaude(["alice"]);
			const gh = fakeGh(
				gatedMap(
					"**Gated on:** the affiliate desk replies — abandon if: we ship without them",
				),
			);
			expect((await mapAsAlice(1080, gh)).stdout).toBe("1114\n");
		});

		it("keeps a child whose gate will not parse, and says which (mantahostels#633's shape)", async () => {
			fakeClaude(["alice"]);
			const gh = fakeGh(gatedMap("**Gated until:** next Tuesday sometime"));
			const r = await mapAsAlice(1080, gh);
			expect(r.status).toBe(0);
			expect(r.stdout).toBe("1145\n1114\n");
			expect(r.stderr).toMatch(/#1145 carries a \*\*Gated until:\*\* line/);
		});

		it("keeps a child whose condition gate will not parse, and says which (mantahostels#2706)", async () => {
			fakeClaude(["alice"]);
			const gh = fakeGh(gatedMap("**Gated on:** the desk replies"));
			const r = await mapAsAlice(1080, gh);
			expect(r.stdout).toBe("1145\n1114\n");
			expect(r.stderr).toMatch(/#1145 carries a \*\*Gated on:\*\* line/);
		});

		it("spends no extra API call on the gate filter", async () => {
			fakeClaude(["alice"]);
			const gh = fakeGh(
				gatedMap("**Gated until:** 2099-01-01 — the corpus is not deep enough"),
			);
			await mapAsAlice(1080, gh);
			const paths = ghCalls().map((l) => l.split(" ")[1]);
			expect(paths.sort()).toEqual([subIssues(1080), "graphql"].sort());
		});

		it("refuses, printing nothing, when the map's children cannot be read", async () => {
			fakeClaude(["alice"]);
			const gh = fakeGh({}, [subIssues(1080)]);
			const r = await mapAsAlice(1080, gh);
			expect(r.status).toBe(1);
			expect(r.stdout).toBe("");
			expect(r.stderr).toMatch(/could not read the children of #1080/);
			expect(r.stderr).toMatch(/unknown — not empty/);
		});

		it("refuses the whole run when one child's blockers cannot be read, naming the child and printing no frontier", async () => {
			fakeClaude(["alice"]);
			const routes = buildMapRoutes(1080, [
				[1145, "open"],
				[1114, "open"],
			]);
			const r = await mapAsAlice(1080, fakeGh(routes, [blockedBy(1114)]));
			expect(r.status).toBe(1);
			expect(r.stdout).toBe("");
			expect(r.stderr).toMatch(/could not read the blockers of #1114/);
		});

		it("never reads the stale issue_dependencies_summary field", async () => {
			fakeClaude(["alice"]);
			const routes: Record<string, unknown> = {
				[subIssues(1080)]: [
					{
						number: 1145,
						state: "open",
						labels: TASK,
						issue_dependencies_summary: { blocked_by: 3 },
					},
				],
				[blockedBy(1145)]: [],
			};
			expect((await mapAsAlice(1080, fakeGh(routes))).stdout).toBe("1145\n");
		});

		it("refuses an unreadable claim store rather than offering a frontier", async () => {
			if (AS_ROOT) return;
			fakeClaude(["alice"]);
			const gh = fakeGh(buildMapRoutes(1080, [[1145, "open"]]));
			fs.mkdirSync(store.paths.issueClaimsDir(), { recursive: true });
			fs.chmodSync(store.paths.issueClaimsDir(), 0o000);
			try {
				const r = await mapAsAlice(1080, gh);
				expect(r.status).toBe(1);
				expect(r.stdout).toBe("");
				expect(r.stderr).toMatch(/unknown — not nothing/);
			} finally {
				fs.chmodSync(store.paths.issueClaimsDir(), 0o755);
			}
		});

		it("warns on stderr that every claim stands, and still answers, when the liveness oracle cannot be read", async () => {
			claimBy("bob", "1145");
			fakeClaude([], 1);
			const gh = fakeGh(
				buildMapRoutes(1080, [
					[1145, "open"],
					[1114, "open"],
				]),
			);
			const r = await mapAsAlice(1080, gh);
			expect(r.status).toBe(0);
			expect(r.stdout).toBe("1114\n");
			expect(r.stderr).toMatch(/every claim below stands/);
		});

		it.each([
			["names the main checkout", (_tree: string) => sb.repo],
			["names the linked worktree", (tree: string) => tree],
			["is unset", (_tree: string) => undefined],
		])(
			"prints the frontier from a linked worktree of the store's repository where CLAUDE_PROJECT_DIR %s — the pair of the other-repository refusal below (#6100)",
			async (_shape, projectDir) => {
				claimBy("bob", "1145");
				fakeClaude(["alice", "bob"]);
				const gh = fakeGh(
					buildMapRoutes(1080, [
						[1145, "open"],
						[1114, "open"],
					]),
				);
				const tree = linkedWorktree();
				const env: NodeJS.ProcessEnv = {
					...process.env,
					CLAUDE_CODE_SESSION_ID: "alice",
					WFC_CLAUDE_BIN: oracle(),
					WFC_GH: gh,
					CLAUDE_PROJECT_DIR: projectDir(tree),
				};
				if (env.CLAUDE_PROJECT_DIR === undefined) delete env.CLAUDE_PROJECT_DIR;
				const r = await runInProcessAsync(FRONTIER, ["--map", "1080"], {
					cwd: tree,
					env,
				});
				expect(r.status).toBe(0);
				expect(r.stdout).toBe("1114\n");
				expect(r.stderr).not.toMatch(/belongs to/);
			},
		);

		it("refuses outright when the claim store belongs to another repository, printing no frontier", async () => {
			claimBy("bob", "1145");
			fakeClaude(["alice", "bob"]);
			const other = emptyRepo.instantiate(path.join(sb.dir, "elsewhere-map"));
			const gh = fakeGh(
				buildMapRoutes(1080, [
					[1145, "open"],
					[1114, "open"],
				]),
			);
			const r = await runInProcessAsync(FRONTIER, ["--map", "1080"], {
				cwd: other,
				env: {
					...process.env,
					CLAUDE_CODE_SESSION_ID: "alice",
					WFC_CLAUDE_BIN: oracle(),
					WFC_GH: gh,
				},
			});
			expect(r.status).toBe(1);
			expect(r.stdout).toBe("");
			expect(r.stderr).toMatch(/not your repository's main checkout/);
			expect(r.stderr).toMatch(/Refusing/);
		});

		it("refuses when it cannot even tell whose repository the claim store is, saying it is not in a git repository and printing no frontier", async () => {
			claimBy("bob", "1145");
			fakeClaude(["alice", "bob"]);
			const nowhere = path.join(sb.dir, "not-a-repo");
			fs.mkdirSync(nowhere, { recursive: true });
			const gh = fakeGh(buildMapRoutes(1080, [[1145, "open"]]));
			const r = await runInProcessAsync(FRONTIER, ["--map", "1080"], {
				cwd: nowhere,
				env: {
					...process.env,
					CLAUDE_CODE_SESSION_ID: "alice",
					WFC_CLAUDE_BIN: oracle(),
					WFC_GH: gh,
				},
			});
			expect(r.status).toBe(1);
			expect(r.stdout).toBe("");
			expect(r.stderr).toMatch(/not in a git repository/);
		});

		it("refuses a blocker read that exits 0 having printed nothing, and prints no frontier", async () => {
			fakeClaude(["alice"]);
			const gh = stubGhRoutes(sb.dir, {
				graphql: buildPrintedAnswer(),
				"*": buildPrintedAnswer(),
			}).gh;
			const r = await mapAsAlice(1080, gh);
			expect(r.status).toBe(1);
			expect(r.stdout).toBe("");
			expect(r.stderr).toMatch(/printed nothing/);
		});

		it("refuses a map with no sub-issues at all rather than calling it clear", async () => {
			fakeClaude(["alice"]);
			const gh = fakeGh({ [subIssues(1080)]: [] });
			const r = await mapAsAlice(1080, gh);
			expect(r.status).toBe(1);
			expect(r.stdout).toBe("");
			expect(r.stderr).toMatch(/no sub-issues at all/);
		});

		it("is silent at exit 0 for a map whose children exist but are all closed", async () => {
			fakeClaude(["alice"]);
			const gh = fakeGh(buildMapRoutes(1080, [[1145, "closed"]]));
			const r = await mapAsAlice(1080, gh);
			expect(r.status).toBe(0);
			expect(r.stdout).toBe("");
			expect(r.stderr).toBe("");
		});

		it("writes nothing to the tracker — every call it makes is a GET", async () => {
			fakeClaude(["alice"]);
			const gh = fakeGh(buildMapRoutes(1080, [[1145, "open"]]));
			await mapAsAlice(1080, gh);
			const calls = ghCalls();
			expect(calls.join("\n")).not.toMatch(/--method|-X POST/);
			expect(calls.join("\n")).not.toMatch(/mutation/);
			expect(calls.length).toBe(2);
		});

		it("refuses --map with no number, and --map with a non-number", async () => {
			fakeClaude(["alice"]);
			const gh = fakeGh({});
			const bare = await runInProcessAsync(FRONTIER, ["--map"], {
				cwd: sb.repo,
				env: { ...process.env, WFC_CLAUDE_BIN: oracle(), WFC_GH: gh },
			});
			expect(bare.status).toBe(2);
			expect(bare.stderr).toMatch(/--map needs a value/);

			const junk = await runInProcessAsync(FRONTIER, ["--map", "wibble"], {
				cwd: sb.repo,
				env: { ...process.env, WFC_CLAUDE_BIN: oracle(), WFC_GH: gh },
			});
			expect(junk.status).toBe(2);
			expect(junk.stdout).toBe("");
			expect(junk.stderr).toMatch(/wants an issue number, not wibble/);
		});

		it("refuses --numbers and --map together rather than guessing", async () => {
			fakeClaude(["alice"]);
			const gh = fakeGh({});
			const r = await mapAsAlice(1080, gh, ["--numbers"]);
			expect(r.status).toBe(2);
			expect(r.stdout).toBe("");
			expect(r.stderr).toMatch(/alternatives, not a pair/);
		});
	});
});
