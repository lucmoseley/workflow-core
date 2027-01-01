// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildArbiterCli,
	buildSeedRepoFn,
	fakeGh,
	freshSandbox,
	readGhCallCount,
	registerSession,
	store,
} from "./lib/arbiter-testkit.ts";
import { COMPACTION_BACKSTOP } from "./lib/compaction-set.js";
import { defineKeyedTemplate } from "./lib/git-fixture.ts";
import { markersDir } from "./lib/marker-root.js";
import { runInProcess } from "./lib/run-in-process.js";

const sb = freshSandbox();
const { cli, readListing: out } = buildArbiterCli(sb);

describe("release-issue on an unfinished build unit, and move-issue (#4535, on #4495)", () => {
	const At = "repos/acme/widgets/issues/645";
	const Unmet = "## Acceptance criteria\n\n- [x] one\n- [ ] two\n";
	const HoldingOn =
		"**Gated on:** 368 post-change stays recorded — abandon if: the change is reverted";
	const buildUnit = ({
		state = "open",
		labels = ["kind:ticket", "takes:implement"],
		body = Unmet,
	} = {}) => ({
		kind: "issue",
		value: {
			number: 645,
			state,
			labels: labels.map((name) => ({ name })),
			body,
		},
	});
	const sliceOne = defineKeyedTemplate(({ cites }: { cites: string }) =>
		buildSeedRepoFn(
			{ "docs/b.md": "slice one\n" },
			{ message: `Do slice one (${cites})` },
		),
	);
	const claimAs = (
		sid: string,
		{
			started = true,
			cites = "Refs #645",
		}: { started?: boolean; cites?: string } = {},
	) => {
		fs.mkdirSync(path.join(sb.repo, ".claude"), { recursive: true });
		fs.writeFileSync(
			path.join(sb.repo, ".claude", "workflow-core.json"),
			JSON.stringify({ contract: 1, founder: "T", tracker: "acme/widgets" }),
		);
		registerSession(sb, sid, process.pid);
		cli(["claim-issue", "645"], { CLAUDE_CODE_SESSION_ID: sid });
		if (!started) return;
		sliceOne.instantiate(sb.repo, { cites });
		const head = execFileSync("git", ["rev-parse", "HEAD"], {
			cwd: sb.repo,
			encoding: "utf8",
		}).trim();
		store.recordCommit(head, sid);
	};
	const release = () =>
		cli(["release-issue", "645"], { CLAUDE_CODE_SESSION_ID: "alice" });

	it("refuses an open, unparked kind:ticket with an unmet criterion, naming the four exits and keeping the claim", () => {
		claimAs("alice");
		fakeGh(sb, { [At]: buildUnit() });
		const r = release();
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("refusing to release #645");
		expect(r.stderr).toContain("No ticket comment or body note moves");
		for (const exit of [
			"scripts/park-blocked.sh",
			"a `needs input:` park with its `**Hand-off:**` block",
			"the 300,000 tripwire",
			"the compaction backstop's hand-off",
		])
			expect(r.stderr).toContain(exit);
		expect(out(["issue-claims"])).toMatch(/^#645\talice/m);
	});

	it("releases at the compaction backstop, and another session then claims it while this one is still open, paired with the refusal above (#8739)", () => {
		claimAs("alice");
		fakeGh(sb, { [At]: buildUnit() });
		const markers = markersDir(sb.repo);
		fs.mkdirSync(markers, { recursive: true });
		fs.writeFileSync(
			path.join(markers, ".session-ceiling-compactions-alice"),
			Array.from({ length: COMPACTION_BACKSTOP }, (_, i) => `c${i}\n`).join(""),
		);
		const oracle = path.join(sb.dir, "claude-live");
		fs.writeFileSync(
			oracle,
			`#!/bin/sh\necho '[{"sessionId":"alice"},{"sessionId":"bob"}]'\n`,
			{ mode: 0o755 },
		);
		const claimAsBob = () =>
			runInProcess(path.join(__dirname, "claim-issue.js"), ["645"], {
				cwd: sb.repo,
				env: {
					...process.env,
					WFC_CLAUDE_BIN: oracle,
					CLAUDE_CODE_SESSION_ID: "bob",
				},
			});
		expect(claimAsBob().stderr).toContain("held by live session alice");
		const r = release();
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/Released the claim on #645/);
		expect(claimAsBob().stdout).not.toContain("held by live session");
		expect(out(["issue-claims"])).toMatch(/^#645\tbob/m);
	});

	it.each([
		["parked", buildUnit({ labels: ["kind:ticket", "parked"] })],
		["closed", buildUnit({ state: "closed" })],
		[
			"every criterion met",
			buildUnit({ body: "## Acceptance criteria\n\n- [x] one\n" }),
		],
		[
			"its open criterion waived",
			buildUnit({
				body: "## Acceptance criteria\n\n- [ ] two **waived:** out of scope\n",
			}),
		],
		["not a kind:ticket", buildUnit({ labels: ["kind:brief"] })],
		[
			"held by its `**Gated until:**` line (#4991)",
			buildUnit({
				body: `${Unmet}\n**Gated until:** 2999-01-01 — data accrues\n`,
			}),
		],
		[
			"held by its `**Gated on:**` line (#4991)",
			buildUnit({ body: `${Unmet}\n${HoldingOn}\n` }),
		],
	])("releases where the issue is %s", (_, answer) => {
		claimAs("alice");
		fakeGh(sb, { [At]: answer });
		const r = release();
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/Released the claim on #645/);
	});

	it.each([
		[
			"a lapsed `**Gated until:**` line",
			"**Gated until:** 2000-01-01 — data accrued",
		],
		[
			"a malformed `**Gated on:**` line",
			"**Gated on:** 368 post-change stays recorded",
		],
		[
			"both gate lines, which gate nothing",
			`**Gated until:** 2999-01-01 — data accrues\n${HoldingOn}`,
		],
	])("still refuses where the unit carries only %s (#4991)", (_, gate) => {
		claimAs("alice");
		fakeGh(sb, { [At]: buildUnit({ body: `${Unmet}\n${gate}\n` }) });
		const r = release();
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("refusing to release #645");
	});

	it("releases the claim park-blocked.sh's record names, reading nothing", () => {
		claimAs("alice");
		fakeGh(sb, { [At]: buildUnit() });
		fs.mkdirSync(markersDir(sb.repo), { recursive: true });
		fs.writeFileSync(
			path.join(markersDir(sb.repo), ".parked-blocked-alice"),
			JSON.stringify({ outcome: "blocked", issue: 645, session: "alice" }),
		);
		const r = release();
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/Released the claim on #645/);
		expect(readGhCallCount(sb)).toBe(0);
	});

	it("releases a unit no commit of this session cites, as a bundle's unstarted member, reading nothing", () => {
		claimAs("alice", { started: false });
		fakeGh(sb, { [At]: buildUnit() });
		const r = release();
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/Released the claim on #645/);
		expect(readGhCallCount(sb)).toBe(0);
	});

	it("releases a unit only another repo's issue of that number cites as started", () => {
		claimAs("alice", { cites: "Refs mantahostels#645" });
		fakeGh(sb, { [At]: buildUnit() });
		const r = release();
		expect(r.status).toBe(0);
		expect(readGhCallCount(sb)).toBe(0);
	});

	it("fails open where the issue will not read, saying the check went unrun", () => {
		claimAs("alice");
		const r = release();
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/Released the claim on #645/);
		expect(r.stderr).toContain("went unchecked");
	});

	it("moves the claim to a running session, the gate aside", () => {
		claimAs("alice");
		registerSession(sb, "copy", process.pid);
		fakeGh(sb, { [At]: buildUnit() });
		const r = cli(["move-issue", "645", "copy"], {
			CLAUDE_CODE_SESSION_ID: "alice",
		});
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("Moved the claim on #645 to session copy.");
		expect(out(["issue-claims"])).toMatch(/^#645\tcopy/m);
		expect(out(["issue-claims"])).not.toMatch(/alice/);
		expect(readGhCallCount(sb)).toBe(0);
	});

	it("refuses to move a started unit's claim to a session not running, keeping it", () => {
		claimAs("alice");
		fakeGh(sb, { [At]: buildUnit() });
		const r = cli(["move-issue", "645", "nobody"], {
			CLAUDE_CODE_SESSION_ID: "alice",
		});
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("session nobody is not running");
		expect(r.stderr).toContain("refusing to release #645");
		expect(out(["issue-claims"])).toMatch(/^#645\talice/m);
	});

	it("moves a gated unit's claim to a session not running (#4991)", () => {
		claimAs("alice");
		fakeGh(sb, { [At]: buildUnit({ body: `${Unmet}\n${HoldingOn}\n` }) });
		const r = cli(["move-issue", "645", "nobody"], {
			CLAUDE_CODE_SESSION_ID: "alice",
		});
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("Moved the claim on #645 to session nobody.");
		expect(out(["issue-claims"])).not.toMatch(/alice/);
	});

	it("moves nothing where this session holds no claim", () => {
		registerSession(sb, "alice", process.pid);
		const r = cli(["move-issue", "645", "copy"], {
			CLAUDE_CODE_SESSION_ID: "alice",
		});
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("No claim of this session's on #645.");
		expect(out(["issue-claims"])).toBe("No issues are claimed.\n");
	});
});
