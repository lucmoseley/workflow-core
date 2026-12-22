// @vitest-environment node

import fs from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import type { RefusedCall } from "./block-cause.js";
import { CORE_FAULT_TEXT } from "./core-fault.js";
import { ISSUE, MIN, NOW } from "./repo-hold-fixture.ts";
import { attachProbeParks, holdLockedOut, readHolds } from "./repo-holds.js";
import {
	at,
	breakHead,
	readFiled,
	readGhCalls,
	repo,
	repoHoldsSandbox,
	serve,
	status,
	tick,
} from "./repo-holds-testkit.ts";

repoHoldsSandbox();

const readBodies = () =>
	fs.existsSync(at("bodies")) ? fs.readFileSync(at("bodies"), "utf8") : "";

describe("the probe hold (#3860)", () => {
	describe("a guard entry that will not load (#4226), the probe's answer injected", () => {
		let failure: { text: string; isOutage: boolean } | null;
		let replayFailure: (command: unknown) => string | null;
		const probe = {
			readProbeFailure: () => failure,
			readReplayFailure: (_root: string, call: RefusedCall) =>
				replayFailure((call.tool_input as { command?: unknown })?.command),
		};
		const probeTick = (now = NOW) => tick(now, [repo], probe);
		const Loading = {
			text: "guard entry: Lexer is not defined",
			isOutage: false,
		};

		beforeEach(() => {
			failure = null;
			replayFailure = () => null;
		});

		it("raises on its first tick, with no outage window, and clears the tick the entry loads again, closing its issue once", () => {
			serve();
			failure = Loading;
			const raised = probeTick();
			expect(raised.broken).toEqual([repo]);
			expect(raised.text).toContain(
				`probe failed in ${repo}: guard entry: Lexer is not defined`,
			);
			expect(raised.text).not.toContain("a hold rises at");
			expect(raised.text).toContain("repo hold raised: probe in");
			expect(readFiled()).toHaveLength(1);
			expect(readBodies()).toContain("guard entry: Lexer is not defined");
			failure = null;

			const { broken, text } = probeTick(NOW + MIN);

			expect(text).toContain("repo hold cleared: probe in");
			expect(text).not.toContain("could not close");
			expect(
				readGhCalls().filter((l) => l.startsWith(`issue close ${ISSUE} `)),
			).toHaveLength(1);
			expect(broken).toEqual([]);
			expect(status(NOW + MIN)).toContain("holds:     none open");
		});

		describe("a locked-out session's hold (#4228)", () => {
			const Fault = `guard-x ${CORE_FAULT_TEXT}, and it fails closed: boom`;
			const StillLocked = `refused a replayed Bash: ${Fault}`;
			beforeEach(() => {
				replayFailure = (command) =>
					command === "locked" ? StillLocked : null;
			});
			const lockOut = (job: string, command: string) => {
				const lines: string[] = [];
				const held = holdLockedOut(
					repo,
					{
						job,
						refusal: Fault,
						call: { tool_name: "Bash", tool_input: { command } },
					},
					NOW,
					(l) => lines.push(l),
				);
				return { held, text: lines.join("\n") };
			};

			it("raises the probe hold with the refusal as its step, files its issue, and attaches each session to it", () => {
				serve();

				const first = lockOut("job7", "locked");
				const second = lockOut("job8", "locked");

				expect(first.text).toContain(
					`repo hold raised: probe in ${repo}: repair the guard code the hook line runs, as its refusal says: guard lockout: ${Fault}`,
				);
				expect(first.held).toMatchObject({
					hold: { id: "probe", issue: ISSUE },
				});
				expect(second.text).toMatch(/session job8; 2 attached$/);
				expect(readFiled()).toHaveLength(1);
				expect(readHolds(repo).holds[0]?.sessions).toEqual(["job7", "job8"]);
			});

			it("keeps the hold while a kept call still fails, though the probe passes", () => {
				serve();
				lockOut("job7", "locked");

				const { text } = probeTick(NOW + MIN);

				expect(text).toContain(
					`repo hold probe: a kept call still fails: ${StillLocked}`,
				);
				expect(text).not.toContain("repo hold cleared");
				expect(readHolds(repo).holds).toHaveLength(1);
			});

			it("keeps the hold on its kept call before its issue files, the session not yet attached", () => {
				serve({ isFiling: false });
				const first = lockOut("job7", "locked");
				expect(first.held).toEqual({
					why: "its probe hold has no issue filed yet",
				});

				const { text } = probeTick(NOW + MIN);

				expect(text).toContain("a kept call still fails");
				expect(readHolds(repo).holds).toHaveLength(1);
			});

			it("raises a fresh hold for a session locked out again after the lift", () => {
				serve();
				lockOut("job7", "merits");
				expect(probeTick(NOW + MIN).text).toContain("repo hold cleared");

				const again = lockOut("job7", "locked");

				expect(again.text).toContain("repo hold raised: probe in");
				expect(again.held).toMatchObject({ hold: { id: "probe" } });
				expect(readHolds(repo).holds[0]?.raisedAt).toBe(NOW);
			});

			it("lifts the hold where the kept call passes", () => {
				serve();
				lockOut("job7", "merits");

				const { text } = probeTick(NOW + MIN);

				expect(text).toContain("repo hold cleared: probe in");
			});
		});
	});

	describe("attachProbeParks (#4226)", () => {
		const buildLaunch = (jobId: string, since: number) => ({
			root: repo,
			issues: [7],
			prompt: "/implement 7",
			seat: at("seat"),
			jobId,
			sessionId: `s-${jobId}`,
			launchedAt: NOW - 10 * MIN,
			finishedAt: null,
			block: { since },
		});

		it("attaches each session there that has blocked since the hold rose, once", () => {
			serve();
			breakHead();
			const { broken } = tick();
			const launches = [
				buildLaunch("job7", NOW),
				buildLaunch("job6", NOW - MIN),
			];
			const lines: string[] = [];

			for (const _ of [1, 2])
				attachProbeParks(
					broken,
					launches as Parameters<typeof attachProbeParks>[1],
					(l) => lines.push(l),
				);

			expect(lines).toHaveLength(1);
			expect(lines[0]).toMatch(
				/^repo hold attached: probe in .*; session job7; 1 attached$/,
			);
			expect(readHolds(repo).holds[0]?.sessions).toEqual(["job7"]);
		});
	});
});
