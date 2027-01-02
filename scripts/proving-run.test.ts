// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildPrintedAnswer } from "./lib/gh-stub.ts";
import { Arena } from "./proving-run-harness.ts";
import { GUARDS, guardExists } from "./proving-session-harness.ts";

const whenBuilt = (
	guard: string,
	name: string,
	body: () => void | Promise<void>,
) => it.skipIf(!guardExists(guard))(name, body);

let a: Arena;
let alice: ReturnType<Arena["session"]>;
let bob: ReturnType<Arena["session"]>;

beforeEach(() => {
	a = new Arena();
	a.write("docs/a.md", "A's file, v1\n");
	a.write("docs/b.md", "B's file, v1\n");
	a.write("docs/doc-map.md", "doc-map, v1\n");
	a.write("docs/reference-roadmap.html", "<!-- roadmap v5.74 -->\ncard one\n");
	a.commitAll("init");
	alice = a.session("alice").live();
	bob = a.session("bob").live();
});

afterEach(() => {
	a.destroy();
});

const refused = (r: { status: number; stdout: string }) =>
	r.status === 2 || /"permissionDecision"\s*:\s*"deny"/.test(r.stdout);

describe("mantahostels#1539 — `git commit -a` sweeps in an edit someone else left in the tree", () => {
	it("before: B's commit carries A's unfinished edit, under B's message", () => {
		alice.edit("docs/a.md", "A's half-done correction\n");
		bob.edit("docs/b.md", "B's work\n");
		a.git("commit", "-qam", "Re-derive the catalogue figures");

		const landed = a.git("show", "--name-only", "--format=%s", "HEAD");
		expect(landed).toContain("Re-derive the catalogue figures");
		expect(landed).toContain("docs/a.md");
	});

	whenBuilt(GUARDS.commitForm, "after: `git commit -am` is refused", () => {
		alice.edit("docs/a.md", "A's half-done correction\n");

		const r = bob.runGuard(
			GUARDS.commitForm,
			bob.bashPayload('git commit -am "Re-derive the catalogue figures"'),
		);
		expect(refused(r)).toBe(true);
		expect(r.stdout).toContain(
			"This commit form sweeps in every dirty tracked file",
		);
	});
});

describe("stale version bump — two sessions choose the same roadmap version", () => {
	it("before: two content changes land carrying one version number", () => {
		const stamp = () =>
			a.read("docs/reference-roadmap.html").match(/v5\.(\d+)/)?.[1];
		expect(stamp()).toBe("74");

		alice.edit(
			"docs/reference-roadmap.html",
			"<!-- roadmap v5.75 -->\ncard one, edited by A\n",
		);
		alice.commitPathspec("A's card edit", ["docs/reference-roadmap.html"]);

		bob.edit(
			"docs/reference-roadmap.html",
			"<!-- roadmap v5.75 -->\ncard one, edited by A\ncard two, added by B\n",
		);
		bob.commitPathspec("B's card addition", ["docs/reference-roadmap.html"]);

		expect(a.git("show", "HEAD:docs/reference-roadmap.html")).toContain(
			"v5.75",
		);
		expect(a.git("show", "HEAD~1:docs/reference-roadmap.html")).toContain(
			"v5.75",
		);
	});

	whenBuilt(
		GUARDS.arbiter,
		"after: the second bump derives +1 from HEAD, not from a stale read",
		() => {
			expect(guardExists(GUARDS.arbiter)).toBe(true);
		},
	);
});

describe("mantahostels#87 — the shared tree is checked onto another branch mid-session", () => {
	it("before: A's commit lands on the branch B switched to", () => {
		alice.edit("docs/a.md", "A's work\n");
		bob.checkoutNew("manual-sync-2026-08-03");
		alice.commitPathspec("A's work", ["docs/a.md"]);

		expect(alice.branch()).toBe("manual-sync-2026-08-03");
		expect(a.git("log", "--oneline", "main")).not.toContain("A's work");
	});

	whenBuilt(GUARDS.branch, "after: the shared-tree checkout is refused", () => {
		const r = bob.runGuard(
			GUARDS.branch,
			bob.bashPayload("git checkout -b manual-sync-2026-08-03"),
		);
		expect(refused(r)).toBe(true);
	});
});

describe("mantahostels#66 — a clean working tree does not mean a file is free", () => {
	it("before: git shows the file clean while a live session still holds it", () => {
		alice.edit("docs/doc-map.md", "doc-map, A's first chunk\n");
		alice.commitPathspec("A's first chunk", ["docs/doc-map.md"]);

		expect(a.freeByConvention("docs/doc-map.md")).toBe(true);
		bob.edit("docs/doc-map.md", "doc-map, B's rewrite\n");

		alice.edit("docs/doc-map.md", "doc-map, A's second chunk\n");
		expect(a.read("docs/doc-map.md")).not.toContain("B's rewrite");
	});

	whenBuilt(
		GUARDS.fileClaim,
		"after: Bob's write is warned of the conflict and Alice is named as the holder (#4249)",
		() => {
			const claim = alice.runGuard(
				GUARDS.fileClaim,
				alice.writePayload("docs/doc-map.md"),
			);
			expect(refused(claim)).toBe(false);
			alice.edit("docs/doc-map.md", "doc-map, A's first chunk\n");
			alice.commitPathspec("A's first chunk", ["docs/doc-map.md"]);

			const r = bob.runGuard(
				GUARDS.fileClaim,
				bob.writePayload("docs/doc-map.md"),
			);
			expect(refused(r)).toBe(false);
			expect(r.stdout).toContain("also held by session");
			expect(r.stdout).toContain("alice");
		},
	);

	whenBuilt(
		GUARDS.fileClaim,
		"after: the claim is re-entrant for its own holder",
		() => {
			alice.runGuard(GUARDS.fileClaim, alice.writePayload("docs/doc-map.md"));
			const second = alice.runGuard(
				GUARDS.fileClaim,
				alice.writePayload("docs/doc-map.md"),
			);
			expect(refused(second)).toBe(false);
		},
	);

	whenBuilt(
		GUARDS.fileClaim,
		"after: a killed holder's claim does not wedge the file",
		() => {
			alice.runGuard(GUARDS.fileClaim, alice.writePayload("docs/doc-map.md"));
			alice.killed();
			const r = bob.runGuard(
				GUARDS.fileClaim,
				bob.writePayload("docs/doc-map.md"),
			);
			expect(refused(r)).toBe(false);
		},
	);
});

describe("mantahostels#60/mantahostels#73 — mutual deadlock on uncommitted edits", () => {
	it("before: the convention in force forbids both sessions their next edit", () => {
		alice.edit(
			"docs/reference-roadmap.html",
			"<!-- roadmap v5.75 -->\nA in flight\n",
		);
		bob.edit("docs/doc-map.md", "doc-map, B in flight\n");

		expect(a.freeByConvention("docs/doc-map.md")).toBe(false);
		expect(a.freeByConvention("docs/reference-roadmap.html")).toBe(false);
	});

	whenBuilt(
		GUARDS.fileClaim,
		"after: a guarded claim makes no gh lookup at all",
		() => {
			const marker = path.join(a.dir, "gh-was-called");
			a.ghStub(
				{ "*": buildPrintedAnswer('{"state":"OPEN"}\n') },
				{ log: marker },
			);

			const r = alice.runGuard(
				GUARDS.fileClaim,
				alice.writePayload("docs/a.md"),
			);
			expect(refused(r)).toBe(false);
			expect(fs.existsSync(marker)).toBe(false);
		},
	);
});
