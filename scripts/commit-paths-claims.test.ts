// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { live, store } from "./lib/arbiter-testkit.ts";
import {
	git,
	hookPath,
	runShowingHooks,
	sb,
	write,
} from "./lib/commit-paths-testkit.ts";
import { plantSequencer, ROOT } from "./lib/precommit-gate-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

describe("post-commit's claim release after a commit-paths commit (#3254)", () => {
	const held = ["a.md", "scripts/lib/one.js", "notes.md"];

	beforeEach(() => {
		const hook = hookPath("post-commit");
		fs.writeFileSync(
			hook,
			`#!/bin/sh\nWFC_PLUGIN_ROOT=${shellQuote(ROOT)} WFC_SHARED_FAULT_CHECKERS='{}' exec sh ${shellQuote(path.join(ROOT, ".husky", "post-commit"))}\n`,
		);
		fs.chmodSync(hook, 0o755);
	});

	const commitHeld = () => {
		const alice = live(sb, "alice");
		for (const rel of held) {
			store.acquire(rel, alice);
			write(rel, "alice's edit\n");
		}
		return runShowingHooks(["-m", "mine", "--", ...held], {
			env: { ...process.env, CLAUDE_CODE_SESSION_ID: "alice" },
		});
	};

	const expectReleased = (r: { status: number | null; stderr: string }) => {
		expect(r.status).toBe(0);
		expect(r.stderr).toMatch(/^Released .* — the commit holding/m);
		for (const rel of held) expect(r.stderr).toContain(rel);
		expect(store.listLocks()).toEqual([]);
	};

	it("drops every claim once every hunk the session held has landed", () => {
		expectReleased(commitHeld());
	});

	it.each([
		["written from Bash before its claim", true],
		["claimed after its first write", false],
	])("drops them after a --patch commit of files %s", (_, observedFirst) => {
		const alice = live(sb, "alice");
		for (const rel of held) {
			write(rel, "alice's edit\n");
			if (observedFirst) store.recordObservation(rel, alice, { viaBash: true });
			store.acquire(rel, alice);
		}
		git("add", "-N", "--", ...held);
		const patch = path.join(sb.dir, "mine.patch");
		fs.writeFileSync(patch, git("diff", "--", ...held));
		git("reset", "-q", "--", ...held);
		expectReleased(
			runShowingHooks(["-m", "mine", "--patch", patch], {
				env: { ...process.env, CLAUDE_CODE_SESSION_ID: "alice" },
			}),
		);
	});

	it.each([
		["HEAD^", "a stopped range left"],
		["HEAD", "a single pick rewrote"],
	])(
		"drops them over a leftover .git/sequencer whose abort-safety names %s, as %s (#3298)",
		(rev) => {
			write("b.md");
			git("add", "b.md");
			git("commit", "-qm", "seed b");
			plantSequencer(sb.repo, rev);
			expectReleased(commitHeld());
		},
	);
});
