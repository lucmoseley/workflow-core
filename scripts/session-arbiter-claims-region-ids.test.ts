// @vitest-environment node
// #7725

import { spawn } from "node:child_process";
import fs from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import {
	buildArbiterCli,
	buildSeededRepo,
	freshSandbox,
	live,
	readLockedPaths,
	registerSession,
	SCRIPT,
	store,
} from "./lib/arbiter-testkit.ts";
import { coreFile } from "./lib/core-path-testkit.ts";
import { keptSpawn } from "./lib/kept-spawn.js";

const sb = freshSandbox();
const { cli, readListing: out, inRepo } = buildArbiterCli(sb);

describe("alloc-entry — the next free B<n>, taken atomically", () => {
	const docMap = "docs/doc-map.md";

	const neighbourPid = process.ppid;

	beforeEach(() =>
		fs.writeFileSync(
			inRepo(docMap),
			"# doc map\n\nv1.0 · 21 August 2026\n\n## Section B\n\n### B7 · The last one\n\nBody.\n",
		),
	);

	const alloc = (session: string) =>
		cli(["alloc-entry"], { CLAUDE_CODE_SESSION_ID: session });

	it("hands out max + 1 and claims the slot with it", () => {
		registerSession(sb, "alice", process.pid);
		const r = alloc("alice");
		expect(r.status).toBe(0);
		expect(r.stdout.trim()).toBe("B8");
		expect(readLockedPaths()).toEqual([`${docMap}#B8`]);
	});

	it("hands out the id above the high-water mark where a removed id sits above every live one (#2339)", () => {
		fs.writeFileSync(
			inRepo("docs/doc-map-high-water.json"),
			JSON.stringify({ highWaterMark: 9 }),
		);
		registerSession(sb, "alice", process.pid);
		expect(alloc("alice").stdout.trim()).toBe("B10");
	});

	it("warns, naming the missing high-water file and how to write it, yet still hands out an id (#3357)", () => {
		registerSession(sb, "alice", process.pid);
		const r = alloc("alice");
		expect(r.stdout.trim()).toBe("B8");
		expect(r.stderr).toContain("doc-map-high-water.json is missing");
		expect(r.stderr).toContain('{ "highWaterMark": <n> }');
	});

	it("gives a second session the NEXT id, not the same one", () => {
		registerSession(sb, "alice", process.pid);
		registerSession(sb, "bob", neighbourPid);
		expect(alloc("alice").stdout.trim()).toBe("B8");
		expect(alloc("bob").stdout.trim()).toBe("B9");
	});

	it("gives every id out once under real concurrency", async () => {
		const hosts = Array.from({ length: 6 }, () => spawn("sleep", ["30"]));
		try {
			const sessions = hosts.map((h, i) => {
				registerSession(sb, `s${i}`, h.pid as number);
				return `s${i}`;
			});
			const runs = await Promise.all(
				sessions.map(
					(session) =>
						new Promise<string>((resolve) => {
							const r = keptSpawn("concurrent").spawn(
								process.execPath,
								[SCRIPT, "alloc-entry"],
								{
									cwd: sb.repo,
									env: { ...process.env, CLAUDE_CODE_SESSION_ID: session },
								},
							);
							let stdout = "";
							r.stdout.on("data", (d) => {
								stdout += d;
							});
							r.on("close", () => resolve(stdout.trim()));
						}),
				),
			);
			expect(runs.every((id) => /^B\d+$/.test(id))).toBe(true);
			expect(new Set(runs).size).toBe(sessions.length);
		} finally {
			for (const h of hosts) h.kill();
		}
	});

	it("refuses rather than allocating while a neighbour holds the whole file, naming the holder", () => {
		registerSession(sb, "alice", process.pid);
		registerSession(sb, "bob", neighbourPid);
		store.acquire(docMap, store.identify("alice"));
		const r = alloc("bob");
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("alice");
		expect(r.stdout).toBe("");
	});

	it("walks past a held id without recording a want (#1487)", () => {
		registerSession(sb, "alice", process.pid);
		registerSession(sb, "bob", neighbourPid);
		store.acquire(`${docMap}#B8`, store.identify("alice"));
		expect(alloc("bob").stdout.trim()).toBe("B9");
		expect(store.readWants()).toEqual([]);
	});

	it("refuses on a path that takes no per-entry claim", () => {
		registerSession(sb, "alice", process.pid);
		const r = cli(["alloc-entry", inRepo("CLAUDE.md")], {
			CLAUDE_CODE_SESSION_ID: "alice",
		});
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("no id to allocate");
	});

	it("refuses when the map cannot be read, allocating nothing", () => {
		registerSession(sb, "alice", process.pid);
		fs.rmSync(inRepo(docMap));
		const r = alloc("alice");
		expect(r.status).toBe(1);
		expect(r.stdout).toBe("");
		expect(store.listLocks()).toEqual([]);
	});
});

describe("claim validates the region id it is handed (mantahostels#1313)", () => {
	const docMap = "docs/doc-map.md";

	beforeEach(() =>
		fs.writeFileSync(
			inRepo(docMap),
			[
				"# doc map",
				"",
				"v1.0 · 21 August 2026",
				"",
				"## Section A — document register",
				"",
				"Rows.",
				"",
				"## Section B — figures",
				"",
				"### B1 · The first",
				"",
				"Body of the first entry.",
				"",
			].join("\n"),
		),
	);

	const claim = (subject: string, session = "alice") =>
		cli(["claim", inRepo(subject)], { CLAUDE_CODE_SESSION_ID: session });

	const heldPaths = () => readLockedPaths();

	it("refuses an id the document has no region for, naming it and taking no claim", () => {
		registerSession(sb, "alice", process.pid);
		const r = claim(`${docMap}#A`);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("has no region `A`");
		expect(heldPaths()).toEqual([]);
	});

	it("names the sections the file actually has, so the caller can correct it", () => {
		registerSession(sb, "alice", process.pid);
		const r = claim(`${docMap}#Section`);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("section-a");
		expect(r.stderr).toContain("alloc-entry");
	});

	it("tells a poll loop the refusal is fatal, not contention", () => {
		registerSession(sb, "alice", process.pid);
		const r = claim(`${docMap}#A`);
		expect(r.stderr).toContain("RETRYING WILL NEVER CLEAR IT");
		expect(r.stderr).toContain("exit 2");
	});

	const bigMap = (last: number) => {
		const many = ["# doc map", "", "v1.0 · 21 August 2026", "", "## Section B"];
		for (let n = 1; n <= last; n++)
			many.push("", `### B${n} · Entry`, "", "Body.");
		fs.writeFileSync(inRepo(docMap), `${many.join("\n")}\n`);
	};

	it("truncates the id list", () => {
		registerSession(sb, "alice", process.pid);
		const many = ["# doc map", "", "v1.0 · 21 August 2026"];
		for (let n = 1; n <= 20; n++) many.push("", `## Chapter ${n}`, "", "Text.");
		fs.writeFileSync(inRepo(docMap), `${many.join("\n")}\n`);
		const r = claim(`${docMap}#nonesuch`);
		expect(r.stderr).toMatch(/and \d+ more/);
		expect(r.stderr).not.toContain("chapter-20");
	});

	it("shows the entries AROUND a mistyped entry id, not the first twelve", () => {
		registerSession(sb, "alice", process.pid);
		bigMap(40);
		fs.appendFileSync(inRepo(docMap), "\n### B60 · The last\n\nBody.\n");
		const r = claim(`${docMap}#B50`);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("B40");
		expect(r.stderr).not.toMatch(/\bB1,/);
	});

	it("claims a region the document does have", () => {
		registerSession(sb, "alice", process.pid);
		expect(claim(`${docMap}#B1`).status).toBe(0);
		expect(heldPaths()).toEqual([`${docMap}#B1`]);
	});

	it("claims a `## ` section by its slug", () => {
		registerSession(sb, "alice", process.pid);
		expect(claim(`${docMap}#section-b-preamble`).status).toBe(0);
		expect(heldPaths()).toEqual([`${docMap}#section-b-preamble`]);
	});

	it("still claims an append slot alloc-entry handed out (mantahostels#970)", () => {
		registerSession(sb, "alice", process.pid);
		expect(claim(`${docMap}#B2`).status).toBe(0);
		expect(heldPaths()).toEqual([`${docMap}#B2`]);
	});

	it("refuses `#section-a` on the map, routing the caller to the sidecar and its generator, and taking no claim", () => {
		registerSession(sb, "alice", process.pid);
		const r = claim(`${docMap}#section-a`);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("§A register tables are derived");
		expect(r.stderr).toContain("docs/doc-map-classes.json#A:<path>");
		expect(r.stderr).toContain(
			`node ${coreFile("scripts/generate-doc-map-section-a.js")}`,
		);
		expect(r.stderr).toContain("RETRYING WILL NEVER CLEAR IT");
		expect(heldPaths()).toEqual([]);
	});

	it("refuses a §A row id on the map, which mantahostels#1414 waved through as a slot, saying §A is derived and taking no claim", () => {
		registerSession(sb, "alice", process.pid);
		const r = claim(`${docMap}#A:docs/brand-new.md`);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("§A register tables are derived");
		expect(heldPaths()).toEqual([]);
	});

	it("lets the generator claim §A, which is the one caller that writes it", () => {
		registerSession(sb, "alice", process.pid);
		const r = cli(["claim", inRepo(`${docMap}#section-a`), "--generator"], {
			CLAUDE_CODE_SESSION_ID: "alice",
		});
		expect(r.status).toBe(0);
		expect(heldPaths()).toEqual([`${docMap}#section-a`]);
	});

	it("still mints `section-a` on the write hook's own route, which is ungated", () => {
		registerSession(sb, "alice", process.pid);
		cli(["check", inRepo(docMap), "alice", "Rows."], {
			CLAUDE_CODE_SESSION_ID: "alice",
		});
		expect(heldPaths()).toEqual([`${docMap}#section-a`]);
	});

	it("refuses the same subject inside a `claim-all` set, saying §A is derived and taking no lock", () => {
		registerSession(sb, "alice", process.pid);
		const r = cli(
			["claim-all", inRepo(`${docMap}#B1`), inRepo(`${docMap}#section-a`)],
			{ CLAUDE_CODE_SESSION_ID: "alice" },
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("§A register tables are derived");
		expect(heldPaths()).toEqual([]);
	});

	it("keeps §A's rows out of the sections a mistyped id is offered (mantahostels#1414)", () => {
		registerSession(sb, "alice", process.pid);
		fs.writeFileSync(
			inRepo(docMap),
			[
				"# doc map",
				"",
				"v1.0 · 21 August 2026",
				"",
				"## Section A — document register",
				"",
				"| `docs/alpha.md` | a doc | `source-of-truth` | Direct | — |",
				"| `docs/beta.md` | a doc | `source-of-truth` | Direct | — |",
				"",
				"## Section B — figures",
				"",
				"### B1 · The first",
				"",
				"Body.",
				"",
			].join("\n"),
		);
		const r = claim(`${docMap}#sektion-a`);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("section-a");
		expect(r.stderr).not.toContain("A:docs/alpha.md");
	});

	it("refuses a B<n> BELOW the next free id that no entry uses, naming it, offering alloc-entry and taking no claim", () => {
		registerSession(sb, "alice", process.pid);
		fs.appendFileSync(inRepo(docMap), "\n### B5 · The last\n\nBody.\n");
		const r = claim(`${docMap}#B3`);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("has no region `B3`");
		expect(r.stderr).toContain("alloc-entry");
		expect(heldPaths()).toEqual([]);
	});

	it("falls open when the map cannot be read, claiming as it did before", () => {
		registerSession(sb, "alice", process.pid);
		fs.rmSync(inRepo(docMap));
		expect(claim(`${docMap}#B1`).status).toBe(0);
		expect(heldPaths()).toEqual([`${docMap}#B1`]);
	});

	it("SAYS the claim went unvalidated when the map cannot be read", () => {
		registerSession(sb, "alice", process.pid);
		fs.rmSync(inRepo(docMap));
		const r = claim(`${docMap}#B1`);
		expect(r.stderr).toContain("was never checked against it");
		expect(r.stderr).toContain("check-guard-errors.js");
	});

	it("leaves a bare path alone — there is no region to check", () => {
		registerSession(sb, "alice", process.pid);
		expect(claim(docMap).status).toBe(0);
		expect(heldPaths()).toEqual([docMap]);
	});

	it("leaves a `#` in an unregioned path alone", () => {
		registerSession(sb, "alice", process.pid);
		expect(claim("docs/plan#1.md").status).toBe(0);
		expect(heldPaths()).toEqual(["docs/plan#1.md"]);
	});
});

describe("warns when a regioned path is claimed with no region (mantahostels#1856)", () => {
	const docMap = "docs/doc-map.md";
	const sidecar = "docs/doc-map-classes.json";
	const whole = "takes the WHOLE file";

	const writeMap = () =>
		fs.writeFileSync(
			inRepo(docMap),
			[
				"# doc map",
				"",
				"v1.0 · 21 August 2026",
				"",
				"## Section A — document register",
				"",
				"| `docs/alpha.md` | a doc | `source-of-truth` | Direct | — |",
				"",
				"## Section B — figures",
				"",
				"### B1 · The first",
				"",
				"Body.",
				"",
				"### B2 · The second",
				"",
				"Body.",
				"",
			].join("\n"),
		);

	beforeEach(() => {
		writeMap();
		registerSession(sb, "alice", process.pid);
	});

	const claim = (subject: string) =>
		cli(["claim", inRepo(subject)], { CLAUDE_CODE_SESSION_ID: "alice" });

	const heldPaths = () => readLockedPaths();

	it("warns that it takes the whole file, and still takes the claim at exit 0", () => {
		const r = claim(docMap);
		expect(r.status).toBe(0);
		expect(r.stderr).toContain(whole);
		expect(heldPaths()).toEqual([docMap]);
	});

	it("lists the regions the file has, in the two shapes it still holds", () => {
		const { stderr } = claim(docMap);
		expect(stderr).toContain("section-a");
		expect(stderr).toContain("2 `B<n>` entries, B1 to B2");
		expect(stderr).not.toContain("register row");
	});

	it("names alloc-entry as the route to a new entry's slot", () => {
		expect(claim(docMap).stderr).toContain(`alloc-entry ${docMap}`);
	});

	it("reads the sidecar's keys, which parse under a different reader (mantahostels#1848)", () => {
		fs.writeFileSync(
			inRepo(sidecar),
			JSON.stringify(
				{ "docs/alpha.md": { class: "x" }, "docs/beta.md": { class: "y" } },
				null,
				2,
			),
		);
		const r = claim(sidecar);
		expect(r.status).toBe(0);
		expect(r.stderr).toContain("2 `A:<path>` register rows");
		expect(r.stderr).not.toContain("Its regions: head");
	});

	it("offers alloc-entry only where `B<n>` entries exist", () => {
		fs.writeFileSync(
			inRepo(sidecar),
			JSON.stringify({ "docs/alpha.md": { class: "x" } }, null, 2),
		);
		expect(claim(sidecar).stderr).not.toContain("alloc-entry");
	});

	it("offers no alloc-entry line when the document could not be read", () => {
		fs.rmSync(inRepo(docMap));
		expect(claim(docMap).stderr).not.toContain("alloc-entry");
	});

	it("gives the entry range numerically, not by document order", () => {
		fs.writeFileSync(
			inRepo(docMap),
			[
				"# doc map",
				"",
				"## Section B — figures",
				"",
				"### B40 · Out of order",
				"",
				"Body.",
				"",
				"### B7 · Also out of order",
				"",
				"Body.",
				"",
			].join("\n"),
		);
		expect(claim(docMap).stderr).toContain("2 `B<n>` entries, B7 to B40");
	});

	it("says nothing when the claim names a region", () => {
		const r = claim(`${docMap}#B1`);
		expect(r.status).toBe(0);
		expect(r.stderr).not.toContain(whole);
	});

	it("says nothing on a watched path that has no regions", () => {
		const r = claim("docs/operating-manual.md");
		expect(r.status).toBe(0);
		expect(r.stderr).not.toContain(whole);
	});

	it("leaves a misspelt region exit 2, naming it, and does NOT also warn", () => {
		const r = claim(`${docMap}#sektion-a`);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("has no region `sektion-a`");
		expect(r.stderr).not.toContain(whole);
	});

	it("warns that it takes the whole file even where a neighbour holds it", () => {
		store.acquire(docMap, live(sb, "bob"));
		const r = claim(docMap);
		expect(r.status).toBe(3);
		expect(r.stderr).toContain(whole);
	});

	it("still takes the claim when the map cannot be read", () => {
		fs.rmSync(inRepo(docMap));
		const r = claim(docMap);
		expect(r.status).toBe(0);
		expect(r.stderr).toContain(whole);
		expect(r.stderr).not.toContain("Its regions:");
		expect(heldPaths()).toEqual([docMap]);
	});

	describe("claim-all", () => {
		const claimAll = (...subjects: string[]) =>
			cli(["claim-all", ...subjects.map(inRepo)], {
				CLAUDE_CODE_SESSION_ID: "alice",
			});

		it("warns once, about the offending subject alone", () => {
			const r = claimAll(docMap, "docs/operating-manual.md");
			expect(r.status).toBe(0);
			expect(r.stderr.split(whole)).toHaveLength(2);
			expect(r.stderr).not.toContain(
				"operating-manual.md is claimed per region",
			);
		});

		it("warns once per offending subject, not once per call, naming the sidecar in its own warning", () => {
			fs.writeFileSync(
				inRepo(sidecar),
				JSON.stringify({ "docs/alpha.md": { class: "x" } }, null, 2),
			);
			const r = claimAll(docMap, sidecar);
			expect(r.status).toBe(0);
			expect(r.stderr.split(whole)).toHaveLength(3);
			expect(r.stderr).toContain(`${sidecar} is claimed per region`);
		});

		it("says nothing when every regioned subject names its region", () => {
			const r = claimAll(`${docMap}#B1`, "docs/operating-manual.md");
			expect(r.status).toBe(0);
			expect(r.stderr).not.toContain(whole);
		});

		it("keeps the misspelt-region refusal ahead of the warn", () => {
			const r = claimAll(docMap, `${docMap}#sektion-a`);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("has no region `sektion-a`");
			expect(r.stderr).not.toContain(whole);
		});
	});
});

describe("warns on a `### B<n>` this session never allocated (mantahostels#1424)", () => {
	const docMap = "docs/doc-map.md";

	beforeEach(() =>
		fs.writeFileSync(
			inRepo(docMap),
			[
				"# doc map",
				"",
				"v1.0 · 21 August 2026",
				"",
				"## Section B — figures",
				"",
				"### B7 · The last one",
				"",
				"Body.",
				"",
			].join("\n"),
		),
	);

	const check = (session: string, ids: string, anchor = "Body.") =>
		out(["check", inRepo(docMap), session, anchor, String(anchor.length), ids]);

	const context = (raw: string) =>
		raw ? JSON.parse(raw).hookSpecificOutput.additionalContext : "";

	it("names the id and the alloc-entry recipe", () => {
		registerSession(sb, "alice", process.pid);
		const said = context(check("alice", "B8"));
		expect(said).toContain("B8");
		expect(said).toContain("alloc-entry docs/doc-map.md");
	});

	it("says nothing about an id alloc-entry handed this session", () => {
		registerSession(sb, "alice", process.pid);
		expect(
			cli(["alloc-entry"], { CLAUDE_CODE_SESSION_ID: "alice" }).stdout.trim(),
		).toBe("B8");
		expect(context(check("alice", "B8"))).not.toContain("B8");
	});

	it("says nothing when the write introduces no heading", () => {
		registerSession(sb, "alice", process.pid);
		expect(check("alice", "")).toBe("");
	});

	it("says nothing while this session holds the file whole", () => {
		registerSession(sb, "alice", process.pid);
		store.acquire(docMap, store.identify("alice"));
		expect(context(check("alice", "B8"))).not.toContain("B8");
	});

	it("warns rather than denying, even on an id nobody allocated", () => {
		registerSession(sb, "alice", process.pid);
		const json = JSON.parse(check("alice", "B8"));
		expect(json.hookSpecificOutput.permissionDecision).toBeUndefined();
	});

	it("names every unallocated id at once", () => {
		registerSession(sb, "alice", process.pid);
		const said = context(check("alice", "B8,B9"));
		expect(said).toContain("B8");
		expect(said).toContain("B9");
	});

	it("ignores ids forwarded for a path that takes no region claims", () => {
		registerSession(sb, "alice", process.pid);
		expect(
			out(["check", inRepo("docs/other.md"), "alice", "", "0", "B8"]),
		).toBe("");
	});

	it("ignores a malformed id rather than naming it back", () => {
		registerSession(sb, "alice", process.pid);
		expect(check("alice", "B8x,../etc")).toBe("");
	});
});

describe("list says when a claim is one region, not the file (mantahostels#1313)", () => {
	const docMap = "docs/doc-map.md";

	it("marks a region claim as covering one region", () => {
		registerSession(sb, "alice", process.pid);
		store.acquire(`${docMap}#B190`, store.identify("alice"));
		const printed = out(["list"]);
		expect(printed).toContain("ONE REGION (B190)");
		expect(printed).toContain("its other regions are free");
	});

	it("says nothing of the sort about a whole-file claim", () => {
		registerSession(sb, "alice", process.pid);
		store.acquire(docMap, store.identify("alice"));
		expect(out(["list"])).not.toContain("ONE REGION");
	});

	it("leaves the path column a bare subject, greppable by filename", () => {
		registerSession(sb, "alice", process.pid);
		store.acquire(`${docMap}#B190`, store.identify("alice"));
		const line = out(["list"]).trim().split("\n")[0];
		expect(line.split("\t")[0]).toBe(`HELD   ${docMap}#B190`);
	});
});

describe("releasing a region the rest of the file's dirt no longer pins (mantahostels#1434)", () => {
	const docMap = "docs/doc-map.md";

	const doc = (b196: string, b197: string) =>
		[
			"# doc map",
			"",
			"v1.0 · 21 August 2026",
			"",
			"## Section B — figures",
			"",
			"### B196 · The first",
			"",
			b196,
			"",
			"### B197 · The second",
			"",
			b197,
			"",
		].join("\n");

	const writeMap = (text: string) => fs.writeFileSync(inRepo(docMap), text);
	const alice = () => {
		registerSession(sb, "alice", process.pid);
		return store.identify("alice");
	};
	const release = (subject: string, ...flags: string[]) =>
		cli(["release", ...flags, subject], { CLAUDE_CODE_SESSION_ID: "alice" });

	const committed = buildSeededRepo({
		[docMap]: doc("B196 as committed.", "B197 as committed."),
	});

	beforeEach(() => {
		committed.instantiate(sb.repo);
	});

	it("releases a committed region while a neighbour's edit sits elsewhere", () => {
		store.acquire(`${docMap}#B196`, alice());
		writeMap(doc("B196 as committed.", "B197, mid-edit by a neighbour."));

		expect(release(`${docMap}#B196`).status).toBe(0);
		expect(store.listLocks()).toEqual([]);
	});

	it("still refuses while the claimed region itself is dirty, naming the region", () => {
		store.acquire(`${docMap}#B196`, alice());
		writeMap(doc("B196, half-rewritten.", "B197 as committed."));

		const r = release(`${docMap}#B196`);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(`${docMap}#B196 has uncommitted changes`);
	});

	it("drops a claim on a region that has vanished from the document", () => {
		store.acquire(`${docMap}#B999`, alice());
		expect(release(`${docMap}#B999`).status).toBe(0);
		expect(store.listLocks()).toEqual([]);
	});
});
