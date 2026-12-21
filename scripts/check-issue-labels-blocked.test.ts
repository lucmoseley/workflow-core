// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { defineTemplate } from "./lib/git-fixture.ts";
import { dir, type Issue, run, stubGh } from "./lib/issue-labels-testkit.ts";

describe("a ticket left Blocked in a comment alone (#2309)", () => {
	const Blocked =
		"**Blocked** — the adopters have not bumped their pin, so nothing to test yet.";
	const Gate =
		"**Gated on:** every adopter pins v1.3.16 — check: node scripts/adopter-pins.js — abandon if: the offers are withdrawn\n**Gate basis:** each pin bump is its own ticket, so the last to land sets it";
	const flagged = async (
		issue: Omit<Issue, "number">,
		others: Issue[] = [],
		foreign: Record<number, string> = {},
	) => {
		const r = await run(
			[],
			stubGh([{ ...issue, number: 520 }, ...others], { foreign }),
		);
		return { r, fault: r.out.includes("PROSE-BLOCKED") };
	};

	it("warns where the latest comment opens **Blocked and nothing gates it, naming both remedies", async () => {
		const { r, fault } = await flagged({ comments: ["Started.", Blocked] });
		expect(fault).toBe(true);
		expect(r.status).toBe(0);
		expect(r.out).toContain("#520");
		expect(r.out).toContain("native blocked-by edge");
		expect(r.out).toContain("**Gated on:**");
		expect(r.out).toContain("waiting:external is not a gate");
	});

	it("warns where every native blocker has closed", async () => {
		expect(
			(
				await flagged({
					comments: [Blocked],
					blockers: [{ number: 7, state: "closed" }],
				})
			).fault,
		).toBe(true);
	});

	it("stays silent where an open native blocker holds it", async () => {
		expect(
			(
				await flagged({
					comments: [Blocked],
					blockers: [
						{ number: 7, state: "closed" },
						{ number: 8, state: "open" },
					],
				})
			).fault,
		).toBe(false);
	});

	it("stays silent where the body names an open prose blocker (#3262)", async () => {
		expect(
			(
				await flagged({ comments: [Blocked], body: "**Blocked on** #8" }, [
					{ number: 8 },
				])
			).fault,
		).toBe(false);
	});

	it("warns where every prose blocker has closed", async () => {
		expect(
			(await flagged({ comments: [Blocked], body: "**Blocked on** #8" })).fault,
		).toBe(true);
	});

	it("stays silent where another repo's prose blocker is open", async () => {
		const { r, fault } = await flagged(
			{ comments: [Blocked], body: "**Blocked on** acme/lib#4" },
			[],
			{ 4: "open" },
		);
		expect(fault).toBe(false);
		expect(r.out).not.toContain("BLOCKED-UNREADABLE");
	});

	it("warns where another repo's prose blocker has closed", async () => {
		expect(
			(
				await flagged(
					{ comments: [Blocked], body: "**Blocked on** acme/lib#4" },
					[],
					{
						4: "closed",
					},
				)
			).fault,
		).toBe(true);
	});

	it("warns BLOCKED-UNREADABLE where another repo's prose blocker will not read", async () => {
		const { r, fault } = await flagged(
			{ comments: [Blocked], body: "**Blocked on** acme/lib#4" },
			[],
			{ 4: "fail" },
		);
		expect(fault).toBe(false);
		expect(r.out).toContain("BLOCKED-UNREADABLE");
		expect(r.status).toBe(0);
		expect(r.out).toContain("acme/lib#4");
		expect(r.out).toContain("gh issue view 4 --repo acme/lib");
	});

	it("stays silent where one foreign prose blocker will not read but another is open", async () => {
		const { r, fault } = await flagged(
			{ comments: [Blocked], body: "**Blocked on** acme/lib#4, acme/lib#5" },
			[],
			{ 4: "fail", 5: "open" },
		);
		expect(fault).toBe(false);
		expect(r.out).not.toContain("BLOCKED-UNREADABLE");
	});

	const Here = "https://api.github.com/repos/acme/app";
	it("judges an own-repo qualified prose blocker against the open list, reading nothing (#3271)", async () => {
		const open = await flagged(
			{
				comments: [Blocked],
				body: "**Blocked on** acme/app#8",
				repository_url: Here,
			},
			[{ number: 8, repository_url: Here }],
		);
		expect(open.fault).toBe(false);
		const closed = await flagged({
			comments: [Blocked],
			body: "**Blocked on** acme/app#8",
			repository_url: Here,
		});
		expect(closed.fault).toBe(true);
		const calls = fs.readFileSync(path.join(dir, "calls.log"), "utf8");
		expect(calls).not.toContain("repos/acme/app/issues/8");
	});

	it("stays silent where a gate line holds it", async () => {
		expect((await flagged({ comments: [Blocked], body: Gate })).fault).toBe(
			false,
		);
	});

	it("stays silent where a Gated on line lacks its basis, as the shortlist skips on it", async () => {
		const bare = Gate.split("\n")[0] ?? "";
		expect((await flagged({ comments: [Blocked], body: bare })).fault).toBe(
			false,
		);
	});

	it("stays silent where the Blocked comment is not the latest", async () => {
		expect(
			(await flagged({ comments: [Blocked, "Unblocked: #7 landed."] })).fault,
		).toBe(false);
	});

	it("stays silent on a comment that names Blocked after its opening", async () => {
		expect(
			(await flagged({ comments: ["Not **Blocked** any more."] })).fault,
		).toBe(false);
	});

	const Refused =
		"**Refused attempt 12, 2026-10-26 17:18:** not quiet. `session_count()` = 9 against `--require-quiet=3`.";

	it("warns where the latest comment opens **Refused attempt and nothing gates it, naming what it opens", async () => {
		const { r, fault } = await flagged({ comments: [Blocked, Refused] });
		expect(fault).toBe(true);
		expect(r.out).toContain("#520");
		expect(r.out).toContain("opens **Refused attempt");
	});

	it("stays silent on a **Refused comment that records no attempt", async () => {
		expect(
			(
				await flagged({
					comments: ["**Refused:** the relabel, as out of scope."],
				})
			).fault,
		).toBe(false);
	});

	it("stays silent where a gate line holds a Refused attempt", async () => {
		expect((await flagged({ comments: [Refused], body: Gate })).fault).toBe(
			false,
		);
	});

	it("stays silent where an unexpired Gated until line holds a Refused attempt", async () => {
		expect(
			(
				await flagged({
					comments: [Refused],
					body: "**Gated until:** 2099-01-01 — waiting on a quiet machine\n**Gate basis:** the fleet drains overnight",
				})
			).fault,
		).toBe(false);
	});

	it("stays silent where an open native blocker holds a Refused attempt", async () => {
		expect(
			(
				await flagged({
					comments: [Refused],
					blockers: [{ number: 8, state: "open" }],
				})
			).fault,
		).toBe(false);
	});

	it("reads no comment of an issue that has none", async () => {
		const stub = stubGh([{ number: 521 }]);
		await run([], stub);
		expect(fs.readFileSync(stub.callLog, "utf8")).not.toContain("/comments");
	});

	it.each([
		["the blockers will not read", { comments: [Blocked], blockers: "fail" }],
		[
			"the latest comment will not read",
			{ comments: [Blocked], latestRead: "fail" },
		],
		[
			"the latest comment's page comes back empty",
			{ comments: [Blocked], latestRead: "empty" },
		],
	] as [string, Omit<Issue, "number">][])(
		"warns BLOCKED-UNREADABLE, not PROSE-BLOCKED, where %s",
		async (_, issue) => {
			const { r, fault } = await flagged(issue);
			expect(fault).toBe(false);
			expect(r.out).toContain("BLOCKED-UNREADABLE");
			expect(r.out).toContain("#520");
		},
	);
});

const gitIn = (cwd: string, args: string[]) =>
	execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		env: {
			...process.env,
			GIT_AUTHOR_NAME: "t",
			GIT_AUTHOR_EMAIL: "t@t",
			GIT_COMMITTER_NAME: "t",
			GIT_COMMITTER_EMAIL: "t@t",
		},
	}).trim();

const releaseBuilt = (
	rendered: (source: string) => string,
	plugin = "workflow-core",
) =>
	defineTemplate((root) => {
		fs.mkdirSync(path.join(root, ".claude-plugin"));
		fs.writeFileSync(
			path.join(root, ".claude-plugin", "plugin.json"),
			JSON.stringify({ name: plugin }),
		);
		gitIn(root, ["init", "-q", "-b", "main"]);
		gitIn(root, [
			"commit",
			"-q",
			"--allow-empty",
			"-m",
			"Cite #5684 and build the module (#5683)",
		]);
		const source = gitIn(root, ["rev-parse", "HEAD"]);
		gitIn(root, ["commit", "-q", "--allow-empty", "-m", rendered(source)]);
		gitIn(root, ["tag", "v1.0.0"]);
	});

const coreRelease = (source: string) =>
	`Release workflow-core v1.0.0, rendered from ${source}`;
const released = releaseBuilt(coreRelease);
const unrendered = releaseBuilt(() => "Release workflow-core v1.0.0");
const adopterReleased = releaseBuilt(coreRelease, "adopter");

describe("a shipped ticket gated on an adopter's issue (#5698)", () => {
	const gated = (ref: string) =>
		`**Gated on:** ${ref} closes — abandon if: the adopter drops the module\n**Gate basis:** the adopter ticket consumes the build`;
	const shippedGated = async (issue: Issue) =>
		(await run([], stubGh([issue]))).out;

	it("warns where the ticket's build is in the newest release, naming the tag and the adopter ticket", async () => {
		released.instantiate(dir);
		const out = await shippedGated({
			number: 5683,
			body: gated("lucmoseley/mantahostels#3905"),
		});
		expect(out).toContain("SHIPPED-GATED");
		expect(out).toContain("#5683");
		expect(out).toContain("shipped in v1.0.0");
		expect(out).toContain("lucmoseley/mantahostels#3905");
	});

	it.for([
		{
			what: "a ticket a released subject cites outside its trailing reference",
			number: 5684,
			ref: "m/t#3905",
		},
		{ what: "a gate on its own repo's issue", number: 5683, ref: "#12" },
	])("stays silent on $what", async ({ number, ref }) => {
		released.instantiate(dir);
		expect(await shippedGated({ number, body: gated(ref) })).not.toContain(
			"SHIPPED-GATED",
		);
	});

	it("stays silent in an adopter on the release the core-host case warns on (#5758)", async () => {
		adopterReleased.instantiate(dir);
		const out = await shippedGated({ number: 5683, body: gated("m/t#3905") });
		expect(out).not.toContain("SHIPPED-GATED");
		expect(out).not.toContain("Unread: the newest release");
	});

	it("stays silent where the directory is no clone", async () => {
		expect(
			await shippedGated({ number: 5683, body: gated("m/t#3905") }),
		).not.toContain("SHIPPED-GATED");
	});

	it("says SHIPPED-GATED is unjudged where the newest tag names no source", async () => {
		unrendered.instantiate(dir);
		const out = await shippedGated({ number: 5683, body: gated("m/t#3905") });
		expect(out).not.toContain("its build shipped");
		expect(out).toContain(
			"Unread: the newest release's commits (v1.0.0: its message carries no rendered-from line), so SHIPPED-GATED is unjudged.",
		);
	});
});
