// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { gateClone, pushOnto } from "./lib/guard-registry-landing-testkit.ts";

describe("scripts/landing-registry-gate.js refuses only the faults a queue push adds to main's tree (#3074)", () => {
	it("refuses a row whose guard a live neighbour holds dirty in the shared tree, whose bytes the push does not carry", () => {
		const { root, git, commit } = gateClone();
		const tip = git("rev-parse", "HEAD");
		const sha = commit(
			{ "scripts/guard-amend.sh": "#!/bin/sh\nexit 1\n" },
			"stale",
		);
		fs.writeFileSync(
			path.join(root, "scripts/guard-amend.sh"),
			"#!/bin/sh\nexit 4\n",
		);
		const r = pushOnto(root, { sha, tip }, [
			{
				path: "scripts/guard-amend.sh",
				sessionId: "neighbour-session",
				pid: 4242,
				alive: true,
				claimedAt: new Date().toISOString(),
			},
		]);
		expect(r.status, r.stderr).toBe(2);
		expect(r.stderr).not.toContain("not refusing");
		expect(r.stderr).toContain("STALE-PROSE  scripts/guard-amend.sh");
	});

	it("passes a push whose tree carries only the stale rows main's tip already has", () => {
		const { root, commit } = gateClone();
		const tip = commit(
			{ "scripts/guard-amend.sh": "#!/bin/sh\nexit 1\n" },
			"stale on main",
		);
		fs.mkdirSync(path.join(root, "docs"), { recursive: true });
		const sha = commit({ "docs/note.md": "unrelated\n" }, "unrelated");
		const r = pushOnto(root, { sha, tip });
		expect(r.status, r.stderr).toBe(0);
	});
});
