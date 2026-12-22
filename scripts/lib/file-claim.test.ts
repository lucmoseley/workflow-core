// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	SCRIPT as ARBITER,
	freshSandbox,
	gitRepo,
	live,
	store,
	storeAt,
} from "./arbiter-testkit.ts";
import { recordToolWrite } from "./arbiter-tool-record.js";
import { AS_ROOT } from "./as-root-testkit.ts";
import {
	buildWritePayload,
	docMap,
	expectAllowNoDeny,
	fileClaimSandbox,
	plainDoc,
	run,
	sb,
	standIn,
} from "./file-claim-testkit.ts";
import { cutWorktree } from "./git-fixture.ts";
import { runCore, splitCheckout } from "./guard-core-testkit.ts";
import { readRuleText } from "./rule-text.js";
import { runInProcess } from "./run-in-process.js";
import { useScratchCore } from "./scratch-core-testkit.ts";

// code-edges loads: ../../docs/agents/rules/guard-authoring.txt

fileClaimSandbox();

const readFaults = (logPath = store.errorLog()) => {
	if (!fs.existsSync(logPath)) return [];
	return fs
		.readFileSync(logPath, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => {
			const [when, where, what] = line.split("\t");
			return { when, where, what };
		});
};

interface Lock {
	path: string;
	sessionId: string;
}
const heldPaths = () => (store.listLocks() as Lock[]).map((l) => l.path);
const holderOf = (rel: string) =>
	(store.listLocks() as Lock[]).find((l) => l.path === rel)?.sessionId;

describe("what it pulls out of the hook payload", () => {
	const argvOf = (
		payload: Record<string, unknown>,
		env: Record<string, string> = {},
	) => {
		const seen: string[][] = [];
		run(payload, { arbiterCheck: standIn("", seen), env });
		expect(seen).toHaveLength(1);
		return seen[0];
	};

	it("hands the arbiter the check subcommand and the file", () => {
		expect(argvOf(buildWritePayload(docMap()))).toEqual([
			"check",
			docMap(),
			"s",
			"",
			"0",
			"",
		]);
	});

	it("forwards Edit's old_string as the anchor that places the write (mantahostels#970)", () => {
		expect(
			argvOf({
				session_id: "s",
				tool_name: "Edit",
				tool_input: { file_path: docMap(), old_string: "### B42 · A debt" },
			})[3],
		).toBe("### B42 · A debt");
	});

	it("truncates a very long anchor rather than failing the exec", () => {
		const anchor = "x".repeat(20_000);
		const argv = argvOf({
			session_id: "s",
			tool_name: "Edit",
			tool_input: { file_path: docMap(), old_string: anchor },
		});
		expect(argv[3]).toHaveLength(8000);
		expect(anchor.startsWith(argv[3])).toBe(true);
		expect(argv[4]).toBe("20000");
	});

	it("keeps a newline-terminated anchor whole, so it is not read as truncated (mantahostels#1188)", () => {
		const anchor = "### B42 · A debt\nand its owner\n";
		const argv = argvOf({
			session_id: "s",
			tool_name: "Edit",
			tool_input: { file_path: docMap(), old_string: anchor },
		});
		expect(argv[3]).toBe(anchor);
		expect(argv[4]).toBe(String(anchor.length));
	});

	it("keeps every trailing newline, not just the last (mantahostels#1188)", () => {
		const anchor = "### B42 · A debt\n\n\n\n";
		const argv = argvOf({
			session_id: "s",
			tool_name: "Edit",
			tool_input: { file_path: docMap(), old_string: anchor },
		});
		expect(argv[3]).toBe(anchor);
		expect(argv[4]).toBe(String(anchor.length));
	});

	it("forwards the `### B<n>` ids the write introduces (mantahostels#1424)", () => {
		expect(
			argvOf({
				session_id: "s",
				tool_name: "Edit",
				tool_input: {
					file_path: docMap(),
					old_string: "### B7 · The last\n\nBody.",
					new_string:
						"### B7 · The last\n\nBody.\n\n### B8 · New\n\nBody.\n\n### B9 · Newer",
				},
			})[5],
		).toBe("B8,B9");
	});

	it("does not forward a heading the edit only re-types", () => {
		expect(
			argvOf({
				session_id: "s",
				tool_name: "Edit",
				tool_input: {
					file_path: docMap(),
					old_string: "### B7 · The last\n\nOld body.",
					new_string: "### B7 · The last\n\nNew body.",
				},
			})[5],
		).toBe("");
	});

	it("ignores a `### B<n>` that is not at the start of a line", () => {
		expect(
			argvOf({
				session_id: "s",
				tool_name: "Edit",
				tool_input: {
					file_path: docMap(),
					new_string: "see also ### B8 · New, which is prose",
				},
			})[5],
		).toBe("");
	});

	it("sends no ids for a Write, which carries content rather than new_string", () => {
		expect(
			argvOf({
				session_id: "s",
				tool_name: "Write",
				tool_input: { file_path: docMap(), content: "### B8 · New" },
			})[5],
		).toBe("");
	});

	it("reads notebook_path, which NotebookEdit sends instead of file_path", () => {
		const nb = path.join(sb.repo, "docs/notes.ipynb");
		expect(
			argvOf({
				session_id: "s",
				tool_name: "NotebookEdit",
				tool_input: { notebook_path: nb },
			})[1],
		).toBe(nb);
	});

	it("prefers the payload's session_id over the environment", () => {
		expect(
			argvOf(buildWritePayload(docMap()), {
				CLAUDE_CODE_SESSION_ID: "from-env",
			})[2],
		).toBe("s");
	});

	it("falls back to CLAUDE_CODE_SESSION_ID when the payload carries none", () => {
		const argv = argvOf(
			{ tool_name: "Write", tool_input: { file_path: docMap() } },
			{ CLAUDE_CODE_SESSION_ID: "from-env" },
		);
		expect(argv[2]).toBe("from-env");
	});

	it("passes an empty session through rather than inventing one", () => {
		expect(
			argvOf({ tool_name: "Write", tool_input: { file_path: docMap() } })[2],
		).toBe("");
	});
});

describe("the arbiter's verdict reaches the tool", () => {
	it("stays silent on a file nobody holds, having actually looked", () => {
		live(sb, "a");
		expectAllowNoDeny(run(buildWritePayload(docMap(), { session_id: "a" })));
		expect(heldPaths()).toContain("docs/doc-map.md");
	});

	it("lets a write to a file a live session holds through, warning of the merge conflict and naming the holder (#4249)", () => {
		live(sb, "alice");
		run(buildWritePayload(docMap(), { session_id: "alice" }));
		live(sb, "bob");

		const { output } = run(buildWritePayload(docMap(), { session_id: "bob" }));
		expect(output?.permissionDecision).toBeUndefined();
		expect(output?.additionalContext).toContain(
			"docs/doc-map.md is also held by session alice",
		);
		expect(output?.additionalContext).toContain("merge conflict");
	});

	it("lets the holder keep writing its own file", () => {
		live(sb, "alice");
		run(buildWritePayload(docMap(), { session_id: "alice" }));
		expectAllowNoDeny(
			run(buildWritePayload(docMap(), { session_id: "alice" })),
		);
	});

	it("says nothing about product code", () => {
		live(sb, "a");
		const r = run(
			buildWritePayload(path.join(sb.repo, "app/page.tsx"), {
				session_id: "a",
			}),
		);
		expect(r.output).toBeNull();
		expect(r.logs).toEqual([]);
	});

	it("allows a scripts/ file another session holds — detect-only, never refused", () => {
		live(sb, "alice");
		store.acquire("scripts/evidence-audit.py", store.identify("alice"));
		live(sb, "bob");
		expectAllowNoDeny(
			run(
				buildWritePayload(path.join(sb.repo, "scripts/evidence-audit.py"), {
					session_id: "bob",
				}),
			),
		);
	});

	it("warns on a held notebook", () => {
		const nb = path.join(sb.repo, "docs/nb.ipynb");
		live(sb, "alice");
		store.acquire("docs/nb.ipynb", store.identify("alice"));
		live(sb, "bob");

		const { output } = run({
			session_id: "bob",
			tool_name: "NotebookEdit",
			tool_input: { notebook_path: nb },
		});
		expect(output?.permissionDecision).toBeUndefined();
		expect(output?.additionalContext).toContain(
			"docs/nb.ipynb is also held by session alice",
		);
	});

	it("does not deny on a claim whose holder has died", () => {
		store.acquire("docs/doc-map.md", {
			sessionId: "gone",
			pid: 4_194_303,
			procStart: "1",
			durable: true,
		});
		live(sb, "bob");
		expectAllowNoDeny(run(buildWritePayload(docMap(), { session_id: "bob" })));
		expect(holderOf("docs/doc-map.md")).toBe("bob");
	});

	it("names a held host file at the project's path in an adopter whose plugin carries the same path (#6485)", () => {
		const core = useScratchCore(sb.dir);
		fs.mkdirSync(path.join(core, "docs"));
		fs.writeFileSync(path.join(core, "docs/environment.md"), "a\n");
		const held = path.join(sb.repo, "docs/environment.md");
		fs.writeFileSync(held, "a\n");
		store.acquire("docs/environment.md", live(sb, "theirs"));
		const said = run(buildWritePayload(held)).output?.additionalContext;
		expect(said).toContain("docs/environment.md is also held by session");
		expect(said).toContain(`node ${core}/scripts/session-arbiter.js list`);
		expect(said).not.toContain(`${core}/docs/environment.md`);
	});

	it("relays a note carrying a field it cannot carry, and names the field dropped (mantahostels#2387)", () => {
		const r = run(buildWritePayload(docMap()), {
			arbiterCheck: standIn(
				JSON.stringify({
					hookSpecificOutput: {
						hookEventName: "PreToolUse",
						additionalContext: "a note",
						someFutureField: 1,
					},
				}),
			),
		});
		expect(r.output).toEqual({ additionalContext: "a note" });
		expect(r.logs).toEqual([
			"arbiter answered fields a dispatcher part cannot carry — dropped: hookSpecificOutput.someFutureField",
		]);
	});

	it("relays a field sitting BESIDE hookSpecificOutput into the log, never in silence", () => {
		const r = run(buildWritePayload(docMap()), {
			arbiterCheck: standIn(
				JSON.stringify({
					hookSpecificOutput: {
						hookEventName: "PreToolUse",
						additionalContext: "a note",
					},
					systemMessage: "beside it",
				}),
			),
		});
		expect(r.output).toEqual({ additionalContext: "a note" });
		expect(r.logs).toEqual([
			"arbiter answered fields a dispatcher part cannot carry — dropped: systemMessage",
		]);
	});

	it("allows, logged, on an answer that is not JSON", () => {
		const r = run(buildWritePayload(docMap()), {
			arbiterCheck: standIn("not json"),
		});
		expect(r.output).toBeNull();
		expect(r.logs).toEqual([
			"arbiter answered output that is not JSON — write allowed unchecked",
		]);
	});
});

describe("faults the core cannot see past", () => {
	it("logs a payload whose shape no longer carries a path", () => {
		const r = run({ session_id: "s", tool_name: "Write", tool_input: {} });
		expect(r.output).toBeNull();
		expect(r.logs).toEqual([
			"no file_path or notebook_path in payload — write allowed unchecked",
		]);
	});

	it("logs, and forwards no ids, where new_string is not a string (mantahostels#1424)", () => {
		const seen: string[][] = [];
		const r = run(
			{
				session_id: "s",
				tool_name: "Edit",
				tool_input: { file_path: docMap(), new_string: 42 },
			},
			{ arbiterCheck: standIn("", seen) },
		);
		expect(seen[0][5]).toBe("");
		expect(r.logs[0]).toMatch(/entry ids dropped/);
	});

	const sealTheStore = () => {
		live(sb, "alice");
		run(buildWritePayload(docMap(), { session_id: "alice" }));
		fs.chmodSync(store.paths.locksDir(), 0o000);
		live(sb, "bob");
	};
	const unseal = () => fs.chmodSync(store.paths.locksDir(), 0o755);

	it.skipIf(AS_ROOT)(
		"an unreadable lock store allows the write, but says so rather than going quiet (mantahostels#174)",
		() => {
			sealTheStore();
			try {
				const { output } = run(
					buildWritePayload(docMap(), { session_id: "bob" }),
				);
				expect(output?.permissionDecision).toBeUndefined();
				expect(output?.additionalContext).toMatch(/store is unreadable/);
			} finally {
				unseal();
			}
		},
	);

	it.skipIf(AS_ROOT)(
		"records the unreadable store where check-guard-errors.js reads it (mantahostels#174)",
		() => {
			sealTheStore();
			try {
				run(buildWritePayload(docMap(), { session_id: "bob" }));
				const claim = readFaults().filter((f) => f.where === "claim");
				expect(claim).toHaveLength(1);
				expect(claim[0].what).toMatch(/could not use the lock store/);
			} finally {
				unseal();
			}
		},
	);

	it.skipIf(AS_ROOT)(
		"never accuses a session of an unallocated id it cannot check (mantahostels#1424)",
		() => {
			sealTheStore();
			try {
				const { output } = run(
					buildWritePayload(docMap(), {
						session_id: "bob",
						tool_input: {
							file_path: docMap(),
							old_string: "x",
							new_string: "### B8 · New",
						},
					}),
				);
				expect(JSON.stringify(output)).not.toContain("B8");
			} finally {
				unseal();
			}
		},
	);
});

describe("what the arbiter emits on a note (mantahostels#2387)", () => {
	it("carries exactly the two key sets the core's unwrap requires", () => {
		gitRepo(sb);
		fs.writeFileSync(plainDoc(), "an edit nobody claims\n");
		live(sb, "alice");
		const r = runInProcess(ARBITER, ["check", plainDoc(), "alice", "", "", ""]);
		expect(r.status).toBe(0);
		const parsed = JSON.parse(r.stdout);
		expect(Object.keys(parsed)).toEqual(["hookSpecificOutput"]);
		expect(Object.keys(parsed.hookSpecificOutput).sort()).toEqual([
			"additionalContext",
			"hookEventName",
		]);
		expect(parsed.hookSpecificOutput.hookEventName).toBe("PreToolUse");
		expect(parsed.hookSpecificOutput.additionalContext).toMatch(
			/uncommitted changes that no live session claims/,
		);
	});
});

describe("the cases a mutant must not survive (#2788)", () => {
	const argvOf = (toolInput: Record<string, unknown>) => {
		const seen: string[][] = [];
		const r = run(
			{ session_id: "s", tool_name: "Edit", tool_input: toolInput },
			{ arbiterCheck: standIn("", seen) },
		);
		return { argv: seen[0], logs: r.logs };
	};

	it("forwards at most 64 new ids", () => {
		const ids = Array.from({ length: 70 }, (_, i) => `B${100 + i}`);
		const { argv } = argvOf({
			file_path: docMap(),
			new_string: ids.map((id) => `### ${id} · x`).join("\n"),
		});
		expect(argv[5].split(",")).toEqual(ids.slice(0, 64));
	});

	it("forwards the new ids sorted and once each", () => {
		const { argv } = argvOf({
			file_path: docMap(),
			new_string: "### B9 · a\n### B8 · b\n### B9 · c",
		});
		expect(argv[5]).toBe("B8,B9");
	});

	it("drops the anchor and the ids, logged, where old_string is not a string", () => {
		const { argv, logs } = argvOf({
			file_path: docMap(),
			old_string: 7,
			new_string: "### B8 · New",
		});
		expect(argv.slice(3)).toEqual(["", "", ""]);
		expect(logs).toEqual([
			`old_string on ${docMap()} is not a string — anchor dropped, whole file claimed`,
			`new_string on ${docMap()} could not be read — entry ids dropped, allocation unchecked`,
		]);
	});

	it("allows, logged, on JSON that is not a hook object", () => {
		const r = run(buildWritePayload(docMap()), {
			arbiterCheck: standIn("null"),
		});
		expect(r.output).toBeNull();
		expect(r.logs).toEqual([
			"arbiter answered output that is not a hook object — write allowed unchecked",
		]);
	});

	it("relays a note for another event alone, never riding with the rules", () => {
		live(sb, "a");
		const r = run(buildWritePayload(plainDoc(), { session_id: "a" }), {
			arbiterCheck: standIn(
				JSON.stringify({
					hookSpecificOutput: {
						hookEventName: "PostToolUse",
						additionalContext: "a note",
					},
				}),
			),
		});
		expect(r.output).toEqual({ additionalContext: "a note" });
	});

	it("carries the context and names a permission decision as dropped", () => {
		const r = run(buildWritePayload(docMap()), {
			arbiterCheck: standIn(
				JSON.stringify({
					hookSpecificOutput: {
						hookEventName: "PreToolUse",
						permissionDecision: "deny",
						permissionDecisionReason: "held",
						additionalContext: "and more",
					},
				}),
			),
		});
		expect(r.output?.permissionDecision).toBeUndefined();
		expect(r.output?.additionalContext).toBe("and more");
		expect(r.logs).toEqual([
			"arbiter answered fields a dispatcher part cannot carry — dropped: hookSpecificOutput.permissionDecision, hookSpecificOutput.permissionDecisionReason",
		]);
	});

	it("reads a ./-relative path as the tier it names", () => {
		live(sb, "a");
		const { output } = run(
			buildWritePayload("./docs/plain.md", { session_id: "a" }),
			{
				arbiterCheck: standIn(""),
			},
		);
		expect(output?.additionalContext).toContain(
			readRuleText("claim-bash-route"),
		);
	});

	it("stays off, logged, on a register that is JSON but not an object", () => {
		fs.writeFileSync(path.join(sb.repo, "docs/doc-map-classes.json"), "[]");
		live(sb, "a");
		const r = run(
			buildWritePayload(path.join(sb.repo, "docs/digest.md"), {
				session_id: "a",
			}),
		);
		expect(r.logs).toEqual([
			`could not read ${sb.repo}/docs/doc-map-classes.json — authority class of docs/digest.md unchecked: the register is not a JSON object`,
		]);
	});

	it("points only a Write at the new-guard surfaces, never an Edit of an absent guard", () => {
		live(sb, "a");
		const r = run(
			buildWritePayload(path.join(sb.repo, "scripts/guard-new.sh"), {
				session_id: "a",
			}),
		);
		expect(r.output?.additionalContext).not.toContain(
			"A NEW GUARD OWES NINE SURFACES",
		);
	});

	it("hands a root CLAUDE.md the claim cluster as well as the agent-doc rule", () => {
		live(sb, "a");
		const { output } = run(
			buildWritePayload(path.join(sb.repo, "CLAUDE.md"), { session_id: "a" }),
		);
		expect(output?.additionalContext).toContain(
			readRuleText("claim-bash-route"),
		);
	});
});

describe("a write from a session in its own worktree (#4242)", () => {
	let at: { main: string; worktree: string };
	const split = freshSandbox((fresh) => {
		at = splitCheckout(path.join(fresh.dir, "split"));
	});

	const classed = (root: string) => {
		fs.mkdirSync(path.join(root, "docs"), { recursive: true });
		fs.writeFileSync(
			path.join(root, "docs/doc-map-classes.json"),
			JSON.stringify({ "docs/digest.md": { class: "derived" } }),
		);
	};

	const envelope = () =>
		run(
			buildWritePayload(path.join(at.worktree, "docs/digest.md"), {
				session_id: "a",
				cwd: at.worktree,
			}),
			{ root: at.main, arbiterCheck: standIn() },
		).output?.additionalContext ?? "";

	it("leads with the authority-class rule on a doc the worktree's register lists", () => {
		classed(at.worktree);
		expect(envelope().startsWith(readRuleText("doc-authority-class"))).toBe(
			true,
		);
	});

	it("hands the docs cluster without it where only the main checkout's register lists the doc", () => {
		classed(at.main);
		const said = envelope();
		expect(said).toContain(readRuleText("file-claim"));
		expect(said).not.toContain(readRuleText("doc-authority-class"));
	});

	const aliceHoldsIn = (root: string) => {
		storeAt(root);
		store.acquire("docs/plain.md", live(split, "alice"));
	};
	const writeFrom = (tree: string, session: string, rel = "docs/plain.md") => {
		storeAt(at.main);
		live(split, session);
		return runCore(
			"guard-file-claim",
			buildWritePayload(path.join(tree, rel), { session_id: session }),
			{ root: at.main, worktree: tree },
		);
	};

	it("warns of the file a session holds in the host's claim store, keyed by its path in the tree (#4397)", () => {
		aliceHoldsIn(at.main);
		const warned = writeFrom(at.worktree, "bob").output;
		expect(warned?.permissionDecision).toBeUndefined();
		expect(warned?.additionalContext).toContain("also held by session alice");
	});

	it("takes no claim on a main-checkout file written from a worktree", () => {
		storeAt(at.main);
		live(split, "bob");
		const r = runCore(
			"guard-file-claim",
			buildWritePayload(path.join(at.main, "docs/plain.md"), {
				session_id: "bob",
			}),
			{ root: at.main, worktree: at.worktree },
		);
		expect(r.output?.permissionDecision).toBeUndefined();
		expect(store.listLocks()).toEqual([]);
	});

	it("warns when two sessions in two worktrees write one doc (#4397)", () => {
		const first = cutWorktree(at.main, "s1");
		const second = cutWorktree(at.main, "s2");
		writeFrom(first, "alice");
		const warned = writeFrom(second, "bob").output;
		expect(warned?.additionalContext).toContain("also held by session alice");
		expect(
			(store.listLocks() as Lock[]).map((l) => [l.sessionId, l.path]),
		).toEqual([["alice", "docs/plain.md"]]);
	});

	it("pins the worktree's copy, not the main checkout's (#4397)", () => {
		const wt = cutWorktree(at.main);
		const hashOf = (tree: string, body: string) => {
			const file = path.join(tree, "docs/plain.md");
			fs.mkdirSync(path.dirname(file), { recursive: true });
			fs.writeFileSync(file, body);
			return spawnSync("git", ["hash-object", file], {
				encoding: "utf8",
			}).stdout.trim();
		};
		hashOf(at.main, "main copy\n");
		const mine = hashOf(wt, "worktree copy\n");
		writeFrom(wt, "bob");
		const back = process.cwd();
		process.chdir(wt);
		try {
			recordToolWrite(path.join(wt, "docs/plain.md"), "bob");
		} finally {
			process.chdir(back);
		}
		const [lock] = store.listLocks() as (Lock & {
			blob?: string;
			preBlob?: string;
		})[];
		expect([lock?.blob, lock?.preBlob]).toEqual([mine, mine]);
	});

	it("takes no claim on the worktree's own .claude/tmp/", () => {
		const nested = cutWorktree(at.main);
		expect(
			writeFrom(nested, "bob", ".claude/tmp/scratch.md").output,
		).toBeNull();
		expect(store.listLocks()).toEqual([]);
	});

	it("takes the claim on the same worktree's doc by its path there", () => {
		writeFrom(cutWorktree(at.main), "bob");
		expect(heldPaths()).toEqual(["docs/plain.md"]);
	});
});
