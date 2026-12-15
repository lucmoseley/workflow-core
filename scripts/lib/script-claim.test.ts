// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CLAIM_HELD_EXIT } from "./arbiter-core.js";
import { buildArbiterCli, freshSandbox, live } from "./arbiter-testkit.ts";
import { mkScratchDir } from "./git-fixture.ts";
import { claimByArbiter, releaseByArbiter } from "./script-claim.js";

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0))
		fs.rmSync(d, { recursive: true, force: true });
});

function stub(body: string): string {
	const dir = mkScratchDir("script-claim-");
	dirs.push(dir);
	const file = path.join(dir, "claim.sh");
	fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
	return file;
}

describe("claimByArbiter", () => {
	it("hands the stand-in the subject, then the session, then --generator", () => {
		const claimCmd = stub('echo "$@" >&2');
		expect(
			claimByArbiter("docs/x.md", { claimCmd, session: "s1", generator: true }),
		).toEqual({
			outcome: "claimed",
			warning: "docs/x.md s1 --generator",
		});
	});

	it("is claimed with no warning where the arbiter is silent", () => {
		expect(claimByArbiter("docs/x.md", { claimCmd: stub("exit 0") })).toEqual({
			outcome: "claimed",
		});
	});

	it("says why on a refusal, from its output or its exit code", () => {
		expect(
			claimByArbiter("docs/x.md", { claimCmd: stub("echo held >&2; exit 1") }),
		).toEqual({ outcome: "refused", why: "held" });
		expect(claimByArbiter("docs/x.md", { claimCmd: stub("exit 4") })).toEqual({
			outcome: "refused",
			why: "the arbiter exited 4",
		});
	});

	it("is held, not refused, on the arbiter's held exit (#6293)", () => {
		expect(
			claimByArbiter("docs/x.md", {
				claimCmd: stub(`echo neighbour >&2; exit ${CLAIM_HELD_EXIT}`),
			}),
		).toEqual({ outcome: "held", warning: "neighbour" });
	});

	it("releases with the subject, then --generator, and says why on a refusal", () => {
		expect(
			releaseByArbiter("docs/x.md", {
				releaseCmd: stub('[ "$*" = "docs/x.md --generator" ]'),
				generator: true,
			}),
		).toEqual({ released: true });
		expect(
			releaseByArbiter("docs/x.md", {
				releaseCmd: stub("echo dirty >&2; exit 1"),
			}),
		).toEqual({ released: false, why: "dirty" });
	});

	describe("against the real arbiter", () => {
		const sb = freshSandbox();

		it("is held, with the warning naming a live neighbour that holds the subject", () => {
			vi.stubEnv("CLAUDE_CODE_SESSION_ID", "claim-writer");
			const file = path.join(sb.repo, "docs/x.md");
			live(sb, "claim-holder");
			expect(
				buildArbiterCli(sb).cli(["claim", file, "claim-holder"]).status,
			).toBe(0);
			const r = claimByArbiter(file, { cwd: sb.repo });
			expect(r.outcome).toBe("held");
			expect(r.outcome === "held" && r.warning).toContain("claim-holder");
		});

		it("claims in this process, leaving its working directory where it was (#7967)", () => {
			vi.stubEnv("CLAUDE_CODE_SESSION_ID", "claim-writer");
			live(sb, "claim-writer");
			const file = path.join(sb.repo, "docs/x.md");
			const before = process.cwd();
			expect(claimByArbiter(file, { cwd: sb.repo }).outcome).toBe("claimed");
			expect(process.cwd()).toBe(before);
			expect(
				buildArbiterCli(sb).cli(["claim", file, "claim-holder"]).status,
			).toBe(CLAIM_HELD_EXIT);
		});
	});
});
