// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { VERIFIED_REF } from "./lib/landing-refs.js";
import { buildManifestText } from "./lib/read-edges-render.js";
import { gitIn } from "./lib/repo-tree-testkit.ts";
import type { RenderSpend } from "./lib/run-prep.mts";
import {
	buildReaders,
	dirtyCheckout,
	execFn as gitExec,
	runSeeing,
} from "./lib/run-vitest-snapshot-testkit.ts";
import { isolateEach, qdir, worktreeOf } from "./lib/run-vitest-testkit.ts";
import { readLaunch } from "./lib/suite-handoff.js";
import { SUITE_NOT_RUN_EXIT } from "./lib/suite-output.js";
import { EDGES_FILE } from "./lib/test-pass-marker.js";
import type { startWaitRender } from "./lib/wait-render.mts";

isolateEach();

type RenderResult = Awaited<
	ReturnType<ReturnType<typeof startWaitRender>["settle"]>
>;

const fakeWaitRender = (result: RenderResult) => {
	const discard = vi.fn((): RenderSpend[] => []);
	const requests: { dir: string; home: string }[] = [];
	const waitRender = (request: (typeof requests)[number]) => {
		requests.push(request);
		expect(fs.existsSync(request.dir)).toBe(true);
		return { settle: () => Promise.resolve(result), discard };
	};
	return { waitRender, requests, discard };
};

const buildManifestCheckout = (text: string) => {
	const dir = dirtyCheckout();
	fs.mkdirSync(path.join(dir, "docs"));
	fs.writeFileSync(path.join(dir, EDGES_FILE), text);
	gitIn(dir, "add", EDGES_FILE);
	gitIn(dir, "commit", "-q", "-m", "manifest");
	return dir;
};

const buildStaleManifestCheckout = () => buildManifestCheckout("stale\n");

const freshening = {
	renderEdges: () => ({
		...buildReaders(),
		[EDGES_FILE]: ["manifest.test.ts"],
	}),
};

describe("a `--queue` snapshot run renders its snapshot during the wait (#7977)", () => {
	it.each([
		{ copy: "stale", text: "stale\n" },
		{ copy: "current", text: buildManifestText(freshening.renderEdges()) },
	])(
		"opens the pinned worktree before the wait and takes the child's render for the selection, rendering nothing after its probe and leaving the working tree's $copy manifest byte-identical (#7969, #8754)",
		async ({ text }) => {
			const dir = buildManifestCheckout(text);
			const wrapperRender = vi.fn(freshening.renderEdges);
			const { waitRender, requests } = fakeWaitRender({
				state: "rendered",
				err: "",
				edges: freshening.renderEdges(),
				renders: [],
			});
			const { code, seen } = await runSeeing(dir, ["--queue", "--changed"], {
				pid: 7977,
				sessionId: "mine",
				snapshotOwner: null,
				queueDir: qdir(),
				...freshening,
				renderEdges: wrapperRender,
				waitRender,
			});
			expect(code).toBe(0);
			expect(wrapperRender).toHaveBeenCalledTimes(1);
			expect(requests).toEqual([{ dir: worktreeOf(dir, 7977), home: dir }]);
			expect(seen.cwd).toBe(worktreeOf(dir, 7977));
			expect(fs.readFileSync(path.join(dir, EDGES_FILE), "utf8")).toBe(text);
			expect(fs.existsSync(worktreeOf(dir, 7977))).toBe(false);
		},
	);

	it("hands vitest the child's render cost and the snapshot's time for the run's ledger row (#7925)", async () => {
		const dir = buildStaleManifestCheckout();
		const { waitRender } = fakeWaitRender({
			state: "rendered",
			err: "",
			edges: freshening.renderEdges(),
			renders: [{ ms: 2500, parsed: 3, files: 10 }],
		});
		const { code, seen } = await runSeeing(dir, ["--queue", "--changed"], {
			pid: 7925,
			sessionId: "mine",
			snapshotOwner: null,
			queueDir: qdir(),
			...freshening,
			waitRender,
		});
		expect(code).toBe(0);
		const { prep } = readLaunch(seen.env);
		expect(prep).toEqual({
			renderS: 2.5,
			renderInWaitS: 2.5,
			renders: 1,
			deriveCache: "partial",
			filesParsed: 3,
			snapshotS: expect.any(Number),
			snapshotInWaitS: expect.any(Number),
		});
	});

	it("renders after the slot opens, as without it, where the child rendered nothing", async () => {
		const dir = buildStaleManifestCheckout();
		const { waitRender } = fakeWaitRender({
			state: "skipped",
			why: "under the floor",
		});
		const wrapperRender = vi.fn(freshening.renderEdges);
		const { code, err } = await runSeeing(dir, ["--queue", "--changed"], {
			pid: 7978,
			sessionId: "mine",
			snapshotOwner: null,
			queueDir: qdir(),
			renderEdges: wrapperRender,
			waitRender,
		});
		expect(code).toBe(0);
		expect(wrapperRender).toHaveBeenCalledTimes(2);
		expect(fs.readFileSync(path.join(dir, EDGES_FILE), "utf8")).toBe("stale\n");
		expect(err).toContain(
			"--queue: the snapshot was not rendered while waiting (under the floor) — rendering it now (#7977).\n",
		);
	});

	it("discards the child's work and the worktree when the wait is refused", async () => {
		const dir = buildStaleManifestCheckout();
		const { waitRender, discard } = fakeWaitRender({
			state: "rendered",
			err: "",
			edges: freshening.renderEdges(),
			renders: [],
		});
		const { code } = await runSeeing(dir, ["--queue", "--changed"], {
			pid: 7979,
			sessionId: "mine",
			snapshotOwner: null,
			queueDir: qdir(),
			waitRender,
			gate: () => ({ limb: "memory", mb: 900, rungMb: 3250 }),
			sleepFn: () => Promise.resolve(),
			timeoutMs: -1,
		});
		expect(code).toBe(SUITE_NOT_RUN_EXIT);
		expect(discard).toHaveBeenCalledTimes(1);
		expect(fs.readFileSync(path.join(dir, EDGES_FILE), "utf8")).toBe("stale\n");
		expect(fs.existsSync(worktreeOf(dir, 7979))).toBe(false);
	});

	it("re-checks the selection on the snapshot while it waits (#7973)", async () => {
		const dir = dirtyCheckout();
		const { waitRender } = fakeWaitRender({
			state: "rendered",
			err: "",
			edges: buildReaders(),
			renders: [],
		});
		const roots: (string | undefined)[] = [];
		let tip = 0;
		await runSeeing(dir, ["--queue", "--changed"], {
			pid: 7980,
			sessionId: "mine",
			snapshotOwner: null,
			queueDir: qdir(),
			waitRender,
			execFn: (
				file: string,
				args: string[],
				opts: Parameters<typeof gitExec>[2],
			) => {
				if (args[0] === "rev-parse" && args.includes(VERIFIED_REF)) {
					tip += 1;
					return String(tip);
				}
				return gitExec(file, args, opts);
			},
			prober: {
				probe: () => null,
				emptied: (_route: unknown, options: { root?: string }) => {
					roots.push(options.root);
					return null;
				},
			},
			gate: () =>
				roots.length === 0 ? { limb: "memory", mb: 900, rungMb: 3250 } : null,
			sleepFn: () => Promise.resolve(),
		});
		expect(roots[0]).toBe(worktreeOf(dir, 7980));
	});
});
