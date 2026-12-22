// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	dir,
	ib,
	readBody,
	readEdits,
	setUpIssueBody,
	store,
} from "./lib/issue-body-store-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

setUpIssueBody();

describe("every command but replace is idempotent", () => {
	const cases: [string, string[], string][] = [
		["append", ["append", "96", "--text", "ENTRY-A"], "## Log\n\nv0\n"],
		[
			"append-section",
			[
				"append-section",
				"96",
				"--heading",
				"Decisions so far",
				"--text",
				"- #131 — the safe path",
			],
			"## Decisions so far\n\n- #128 — one helper\n\n## Not yet specified\n\nfog\n",
		],
		[
			"append-section, several lines",
			[
				"append-section",
				"96",
				"--heading",
				"Log",
				"--text",
				"- held\n  - sub\n- new\n- new",
			],
			"## Log\n\n- held\n\n## Other\n\nfog\n",
		],
		[
			"append-decision",
			["append-decision", "96", "--child", "531", "--gist", "keyed append"],
			"## Decisions so far\n\n- #528 — neighbour's line\n",
		],
		[
			"delete-lines",
			["delete-lines", "96", "--match", "drop me"],
			"keep\ndrop me now\nkeep\n",
		],
		[
			"tick",
			["tick", "96", "--match", "criterion one"],
			"- [ ] criterion one\n- [ ] criterion two\n",
		],
		[
			"annotate",
			[
				"annotate",
				"96",
				"--match",
				"criterion two",
				"--text",
				"**waived:** out of scope",
			],
			"- [ ] criterion one\n- [ ] criterion two\n",
		],
	];

	it.each(cases)("%s: running it twice writes once", (_name, args, start) => {
		fs.writeFileSync(store, start);
		expect(ib(...args).status).toBe(0);
		const once = readBody();
		expect(once).not.toBe(start);
		expect(readEdits()).toBe(1);
		expect(ib(...args).status).toBe(0);
		expect(readEdits()).toBe(1);
		expect(readBody()).toBe(once);
	});
});

describe("what each command actually does", () => {
	const leaves = (start: string, ...args: string[]) => {
		fs.writeFileSync(store, start);
		const r = ib(...args);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		return readBody();
	};
	const refusal = (start: string, ...args: string[]) => {
		fs.writeFileSync(store, start);
		const r = ib(...args);
		expect(r.status).toBe(2);
		expect(readEdits()).toBe(0);
		return r.stderr;
	};

	it("append puts the block at the end, once", () => {
		expect(leaves("## Log\n\nv0", "append", "96", "--text", "ENTRY-A")).toBe(
			"## Log\n\nv0\n\nENTRY-A\n",
		);
	});

	it("append-section lands under its own heading, not a later one", () => {
		expect(
			leaves(
				"## Decisions so far\n\n- #128 — one helper\n\n## Not yet specified\n\nfog\n",
				"append-section",
				"96",
				"--heading",
				"Decisions so far",
				"--text",
				"- #131 — the safe path",
			),
		).toBe(
			"## Decisions so far\n\n- #128 — one helper\n- #131 — the safe path\n\n## Not yet specified\n\nfog\n",
		);
	});

	it("append-section appends each line of a multi-line text, in order", () => {
		expect(
			leaves(
				"## Decisions so far\n\n- #128 — one helper\n\n## Not yet specified\n\nfog\n",
				"append-section",
				"96",
				"--heading",
				"Decisions so far",
				"--text",
				"- #131 — a\n\n- #132 — b\n- #133 — c\n",
			),
		).toBe(
			"## Decisions so far\n\n- #128 — one helper\n- #131 — a\n- #132 — b\n- #133 — c\n\n## Not yet specified\n\nfog\n",
		);
	});

	it("append-section skips a line already in the section and lands the rest", () => {
		expect(
			leaves(
				"## Log\n\n- same\n\n## Other\n\n- new\n",
				"append-section",
				"96",
				"--heading",
				"Log",
				"--text",
				"- same\n- new",
			),
		).toBe("## Log\n\n- same\n- new\n\n## Other\n\n- new\n");
	});

	it("append-section refuses a text with no non-blank line", () => {
		expect(
			refusal(
				"## Log\n",
				"append-section",
				"96",
				"--heading",
				"Log",
				"--text",
				"\n  \n",
			),
		).toContain("nothing to append");
	});

	it("append-section refuses a '## ' line, which would open a section mid-section, offering append --file instead", () => {
		expect(
			refusal(
				"## Log\n",
				"append-section",
				"96",
				"--heading",
				"Log",
				"--text",
				"## New\n- a",
			),
		).toContain("for a new '## ' section use append --file");
	});

	it("append-section refuses a heading that is not there, naming the heading", () => {
		expect(
			refusal(
				"## Something else\n\nbody\n",
				"append-section",
				"96",
				"--heading",
				"Decisions so far",
				"--text",
				"- x",
			),
		).toContain("no '## Decisions so far' section");
	});

	it("delete-lines drops every matching line", () => {
		expect(
			leaves(
				"keep\ndrop me now\nkeep\n",
				"delete-lines",
				"96",
				"--match",
				"drop me",
			),
		).toBe("keep\nkeep\n");
	});

	it("tick ticks only the matching box", () => {
		expect(
			leaves(
				"- [ ] criterion one\n- [ ] criterion two\n",
				"tick",
				"96",
				"--match",
				"criterion one",
			),
		).toBe("- [x] criterion one\n- [ ] criterion two\n");
	});

	it("annotate waives a criterion without touching its neighbour", () => {
		expect(
			leaves(
				"- [ ] criterion one\n- [ ] criterion two\n",
				"annotate",
				"96",
				"--match",
				"criterion two",
				"--text",
				"**waived:** out of scope",
			),
		).toBe(
			"- [ ] criterion one\n- [ ] criterion two **waived:** out of scope\n",
		);
	});

	it("tick refuses when nothing matches, quoting the match text — silence would read as success", () => {
		expect(
			refusal(
				"- [ ] criterion one\n",
				"tick",
				"96",
				"--match",
				"criterion nine",
			),
		).toContain("no checkbox line contains: criterion nine");
	});
});

describe("the write loop", () => {
	it("writes nothing at all when the change is already present", () => {
		fs.writeFileSync(store, "## Log\n\nv0\n\nENTRY-A\n");
		expect(ib("append", "96", "--text", "ENTRY-A").status).toBe(0);
		expect(readEdits()).toBe(0);
	});

	it("refuses a nonsense attempt count instead of reporting NaN writes", () => {
		fs.writeFileSync(store, "## Log\n\nv0\n");
		const r = ib("append", "96", "--text", "ENTRY-A", "--attempts", "abc");
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(/positive whole number/);
		expect(readEdits()).toBe(0);
	});

	it("dry-run prints the body and writes nothing", () => {
		fs.writeFileSync(store, "## Log\n\nv0\n");
		const r = ib("append", "96", "--text", "ENTRY-A", "--dry-run");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("ENTRY-A");
		expect(readEdits()).toBe(0);
		expect(readBody()).toBe("## Log\n\nv0\n");
	});

	// lucmoseley/mantahostels#128
	it("repairs a clobber by re-applying onto the rival's body, so both survive", () => {
		fs.writeFileSync(store, "## Log\n\nv0\n");
		vi.stubEnv("STUB_CLOBBER_ON", "1");
		vi.stubEnv("STUB_CLOBBER_BODY", "## Log\n\nv0\n\nENTRY-B\n");

		const r = ib("append", "96", "--text", "ENTRY-A");

		expect(readBody()).toContain("ENTRY-A");
		expect(readBody()).toContain("ENTRY-B");
		expect(r.stdout).toContain("written and verified (2 writes)");
	});

	it("gives up loudly and saves the unwritten body when a rival never stops", () => {
		fs.writeFileSync(store, "## Log\n\nv0\n");
		vi.stubEnv("STUB_CLOBBER_ON", "all");
		vi.stubEnv("STUB_CLOBBER_BODY", "## Log\n\nv0\n\nENTRY-B\n");

		const r = ib("append", "96", "--text", "ENTRY-A", "--attempts", "3");
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/gave up after 3 writes/);
		expect(readEdits()).toBe(3);

		const rescue = path.join(
			process.env.CLAUDE_JOB_DIR as string,
			"tmp",
			"issue-96-unwritten.md",
		);
		expect(fs.readFileSync(rescue, "utf8")).toContain("ENTRY-A");
	});
});

// #531
describe("append-decision", () => {
	const mapBody =
		"## Decisions so far\n\n- #528 — neighbour's line\n\n## Not yet specified\n\nfog\n";
	const decide = (child: string, gist: string) =>
		runInProcess(
			path.join(__dirname, "issue-body.js"),
			["append-decision", "96", "--child", child, "--gist", gist],
			{ env: process.env },
		);

	it("adds exactly one line to the section, under the ones already there", () => {
		fs.writeFileSync(store, mapBody);
		const r = decide("531", "keyed append");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("issue 96: written and verified");
		expect(readBody()).toBe(
			"## Decisions so far\n\n- #528 — neighbour's line\n- #531 — keyed append\n\n## Not yet specified\n\nfog\n",
		);
	});

	it.each([
		["ending in one newline", "\n"],
		["with no trailing newline", ""],
		["with trailing blank lines", "\n\n\n"],
	])(
		"skips and reports a line already there for this child, whatever its gist, on a body %s",
		(_, tail) => {
			const start = `## Decisions so far\n\n- #528 — neighbour's line\n- #531 — first gist${tail}`;
			fs.writeFileSync(store, start);
			const r = decide("531", "a different gist");
			expect(r.status).toBe(0);
			expect(r.stdout).toContain(
				"issue 96: #531 already has a line in Decisions so far, nothing written: - #531 — first gist",
			);
			expect(readEdits()).toBe(0);
			expect(readBody()).toBe(start);
		},
	);

	it.each([
		["an em dash", "#531 — keyed append"],
		["a hyphen", "#531 - keyed append"],
		["an en dash and no spaces", "#531–keyed append"],
		["the prefix written twice", "#531 — #531 — keyed append"],
	])(
		"drops a leading #<child> prefix written with %s, so the line is not doubled (#7471)",
		(_, gist) => {
			fs.writeFileSync(store, mapBody);
			expect(decide("531", gist).status).toBe(0);
			expect(readBody()).toContain("\n- #531 — keyed append\n");
		},
	);

	it("keeps a leading reference to another issue (#7471)", () => {
		fs.writeFileSync(store, mapBody);
		expect(decide("531", "#528 — superseded").status).toBe(0);
		expect(readBody()).toContain("\n- #531 — #528 — superseded\n");
	});

	it("refuses a gist that is only the prefix, writing nothing (#7471)", () => {
		fs.writeFileSync(store, mapBody);
		const r = decide("531", "#531 —");
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("append-decision needs a --gist");
		expect(readBody()).toBe(mapBody);
	});

	it("keys on the whole number, so #53 is not mistaken for #531", () => {
		fs.writeFileSync(store, "## Decisions so far\n\n- #53 — shorter\n");
		expect(decide("531", "keyed append").status).toBe(0);
		expect(readBody()).toContain("- #531 — keyed append");
	});

	it("reports a neighbour's line lost in the write as not landed", () => {
		fs.writeFileSync(store, mapBody);
		vi.stubEnv("STUB_CLOBBER_ON", "1");
		vi.stubEnv(
			"STUB_CLOBBER_BODY",
			"## Decisions so far\n\n## Not yet specified\n\nfog\n",
		);
		const r = decide("531", "keyed append");
		expect(r.status).toBe(1);
		expect(r.stdout).not.toContain("written and verified");
		expect(r.stderr).toContain("- #528 — neighbour's line");
		expect(r.stderr).toContain("Restore each with append-section");
		expect(readBody()).toContain("- #531 — keyed append");
		const rescue = path.join(
			process.env.CLAUDE_JOB_DIR as string,
			"tmp",
			"issue-96-before-append.md",
		);
		expect(fs.readFileSync(rescue, "utf8")).toBe(mapBody);
	});

	it("exits 1 naming the map when it has no Decisions so far section, writing nothing", () => {
		fs.writeFileSync(store, "## Something else\n\nbody\n");
		const r = decide("531", "keyed append");
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			"issue 96: no '## Decisions so far' section — add the section to the map by hand",
		);
		expect(readEdits()).toBe(0);
		expect(readBody()).toBe("## Something else\n\nbody\n");
	});

	it.each([
		["a multi-line gist", "531", "one\ntwo", "single-line --gist"],
		["an empty gist", "531", "  ", "needs a --gist"],
		[
			"a child that is not a number",
			"#531",
			"gist",
			"--child must be an issue number: #531",
		],
	])(
		"refuses %s before reading the map, saying why and editing nothing",
		(_, child, gist, message) => {
			fs.writeFileSync(store, mapBody);
			const r = decide(child, gist);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(message);
			expect(readEdits()).toBe(0);
		},
	);
});

describe("the lock is never observable without its holder (mantahostels#139)", () => {
	const lockDir = () =>
		path.join(process.env.CLAUDE_CONFIG_DIR as string, "issue-locks");
	const lockFile = () => path.join(lockDir(), "owner-repo-96.lock");

	const age = (file: string) => {
		const when = new Date(Date.now() - 61_000);
		fs.utimesSync(file, when, when);
	};

	const appendUnder = (waitMs: number) => {
		fs.writeFileSync(store, "## Log\n\nv0\n");
		vi.stubEnv("WFC_ISSUE_LOCK_WAIT_MS", String(waitMs));
		return ib("append", "96", "--repo", "owner/repo", "--text", "ENTRY-A");
	};

	const readSeenMidWrite = () => {
		const seen = path.join(dir, "lock-seen");
		return fs.existsSync(seen) ? fs.readFileSync(seen, "utf8") : null;
	};

	beforeEach(() => {
		fs.mkdirSync(lockDir(), { recursive: true });
		vi.stubEnv("STUB_LOCK", lockFile());
		vi.stubEnv("STUB_LOCK_SEEN", path.join(dir, "lock-seen"));
	});

	it("names its holder the instant the lock file exists", () => {
		const r = appendUnder(0);
		expect(r.status).toBe(0);
		expect(JSON.parse(readSeenMidWrite() ?? "{}").pid).toBe(process.pid);
		expect(fs.existsSync(lockFile())).toBe(false);
	});

	it("refuses to steal a fresh lock it cannot parse, leaving it in place and writing without it, saying so", () => {
		fs.writeFileSync(lockFile(), "");
		const r = appendUnder(0);
		expect(r.stderr).toBe(
			`issue-body: lock ${lockFile()} is still held by an unnamed holder after 0ms; writing without it\n`,
		);
		expect(fs.readFileSync(lockFile(), "utf8")).toBe("");
		expect(readBody()).toContain("ENTRY-A");
	});

	it("prints that it writes without the lock when the lock cannot be created (#595)", () => {
		fs.chmodSync(lockDir(), 0o500);
		try {
			const r = appendUnder(0);
			expect(r.stderr).toBe(
				`issue-body: lock ${lockFile()} cannot be created (EACCES); writing without it\n`,
			);
			expect(readBody()).toContain("ENTRY-A");
		} finally {
			fs.chmodSync(lockDir(), 0o700);
		}
	});

	it("steals an unparseable lock once it has aged out", () => {
		fs.writeFileSync(lockFile(), "");
		age(lockFile());

		const r = appendUnder(0);
		expect(r.stderr).toBe("");
		expect(JSON.parse(readSeenMidWrite() ?? "{}").pid).toBe(process.pid);
	});

	it("judges a lock naming no time of taking as an unnamed holder's", () => {
		fs.writeFileSync(lockFile(), JSON.stringify({ pid: process.pid }));
		const r = appendUnder(0);
		expect(r.stderr).toBe(
			`issue-body: lock ${lockFile()} is still held by an unnamed holder after 0ms; writing without it\n`,
		);
	});

	it("refuses a lock held by a live process, printing that it writes without it (#595)", () => {
		const held = JSON.stringify({ pid: process.pid, at: Date.now() });
		fs.writeFileSync(lockFile(), held);
		const r = appendUnder(0);
		expect(r.stderr).toBe(
			`issue-body: lock ${lockFile()} is still held by pid ${process.pid} after 0ms; writing without it\n`,
		);
		expect(fs.readFileSync(lockFile(), "utf8")).toBe(held);
	});

	it("refuses a fresh lock whose holder it may not signal (EPERM) (#4020)", () => {
		const foreign = 4_194_303;
		const realKill = process.kill;
		const kill = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
			if (pid === foreign && signal === 0) {
				throw Object.assign(new Error("EPERM"), { code: "EPERM" });
			}
			return realKill(pid, signal);
		});
		const held = JSON.stringify({ pid: foreign, at: Date.now() });
		fs.writeFileSync(lockFile(), held);
		try {
			const r = appendUnder(0);
			expect(r.stderr).toBe(
				`issue-body: lock ${lockFile()} is still held by pid ${foreign} after 0ms; writing without it\n`,
			);
			expect(fs.readFileSync(lockFile(), "utf8")).toBe(held);
		} finally {
			kill.mockRestore();
		}
	});

	it("takes a lock whose holder is gone", () => {
		const dead = execFileSync("bash", ["-c", 'echo -n "$$"'], {
			encoding: "utf8",
		});
		fs.writeFileSync(
			lockFile(),
			JSON.stringify({ pid: Number(dead), at: Date.now() }),
		);

		const r = appendUnder(0);
		expect(r.stderr).toBe("");
		expect(JSON.parse(readSeenMidWrite() ?? "{}").pid).toBe(process.pid);
	});

	it("gives up by the deadline on a stale lock it cannot delete (#586)", () => {
		fs.writeFileSync(lockFile(), "");
		age(lockFile());
		const realRm = fs.rmSync;
		let refusals = 0;
		const rm = vi.spyOn(fs, "rmSync").mockImplementation((p, opts) => {
			if (p === lockFile() && refusals++ < 2000) {
				throw Object.assign(new Error("EPERM"), { code: "EPERM" });
			}
			return realRm(p, opts);
		});
		try {
			const r = appendUnder(100);
			expect(refusals).toBeGreaterThan(0);
			expect(refusals).toBeLessThan(50);
			expect(r.stderr).toMatch(
				/is stale and cannot be removed \(EPERM\); writing without it/,
			);
		} finally {
			rm.mockRestore();
		}
	});

	it("leaves no temp files beside the lock", () => {
		appendUnder(0);
		expect(fs.readdirSync(lockDir())).toEqual([]);
	});
});
