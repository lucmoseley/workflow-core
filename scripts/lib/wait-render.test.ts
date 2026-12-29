// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import v8 from "node:v8";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkScratchDir } from "./git-fixture.ts";
import { renderWhenFree, startWaitRender } from "./wait-render.mts";

const SNAP_REQUEST = { dir: "/snap", home: "/home", session: null };
const REQUEST = { dir: "/snap", home: "/home", session: "s1", parent: 1 };

const fakeLock = (freeAfter: number) => {
	let tries = 0;
	const calls = { released: 0 };
	return {
		calls,
		lock: {
			holder: () => null,
			acquire: () => ++tries > freeAfter,
			release: () => {
				calls.released += 1;
			},
		},
	};
};

const roomy = {
	availableMb: () => ({ ok: true as const, mb: 4000 }),
	climbMb: () => 0,
};
const buildSayInto = (said: unknown[]) => ({
	say: (line: unknown) => said.push(line),
	hand: (handover: unknown) => said.push(handover),
});
const noSleep = () => Promise.resolve();
const EDGES = { "a.js": ["a.test.ts"] };
const buildUnchanged = () => ({ edges: {}, rewrite: null });

describe("the in-wait render child (#7977)", () => {
	describe("renderWhenFree", () => {
		it("renders once the machine's render lock is free, handing back what the render said", async () => {
			const said: unknown[] = [];
			const { lock, calls } = fakeLock(2);
			await renderWhenFree(REQUEST, {
				...buildSayInto(said),
				lock,
				...roomy,
				sleep: noSleep,
				alive: () => true,
				render: (request, err) => {
					err.write(`err ${request.dir}\n`);
					return { edges: EDGES, rewrite: { given: null, text: "t" } };
				},
			});
			expect(said).toEqual([
				{ state: "locked-out" },
				{ state: "rendering" },
				{ rewrite: { given: null, text: "t" }, edges: EDGES },
				{ state: "rendered", err: "err /snap\n", renders: [] },
			]);
			expect(calls.released).toBe(1);
		});

		it("hands back its own render's spend, and none an earlier render in the process spent (#7925)", async () => {
			const said: unknown[] = [];
			const taken = [
				[{ ms: 9000, parsed: 1, files: 1 }],
				[{ ms: 1500, parsed: 2, files: 10 }],
			];
			await renderWhenFree(REQUEST, {
				...buildSayInto(said),
				lock: fakeLock(0).lock,
				...roomy,
				render: () => ({ edges: EDGES, rewrite: null }),
				takeRenders: () => taken.shift() ?? [],
			});
			expect(said.at(-1)).toEqual({
				state: "rendered",
				err: "",
				renders: [{ ms: 1500, parsed: 2, files: 10 }],
			});
		});

		it("renders at the floor, MemAvailable less the gate's climb", async () => {
			const said: unknown[] = [];
			await renderWhenFree(REQUEST, {
				...buildSayInto(said),
				lock: fakeLock(0).lock,
				availableMb: () => ({ ok: true, mb: 2300 }),
				climbMb: () => 500,
				render: buildUnchanged,
			});
			expect(said.at(-1)).toMatchObject({ state: "rendered" });
		});

		it("renders nothing where MemAvailable will not read", async () => {
			const said: unknown[] = [];
			await renderWhenFree(REQUEST, {
				...buildSayInto(said),
				lock: fakeLock(0).lock,
				availableMb: () => ({ ok: false, error: "no proc" }),
				render: buildUnchanged,
			});
			expect(said).toEqual([
				{ state: "skipped", why: "MemAvailable would not read (no proc)" },
			]);
		});

		it("renders nothing under the floor, and frees the lock", async () => {
			const said: unknown[] = [];
			const { lock, calls } = fakeLock(0);
			let rendered = false;
			await renderWhenFree(REQUEST, {
				...buildSayInto(said),
				lock,
				availableMb: () => ({ ok: true, mb: 2300 }),
				climbMb: () => 501,
				render: () => {
					rendered = true;
					return buildUnchanged();
				},
			});
			expect(said).toEqual([
				{
					state: "skipped",
					why: "MemAvailable 2300 MB less the gate's climb 501 MB is under the 1800 MB render floor",
				},
			]);
			expect(rendered).toBe(false);
			expect(calls.released).toBe(1);
		});

		it("answers skipped where the render code differs from the tree, so the wrapper renders it (#5579)", async () => {
			const said: unknown[] = [];
			await renderWhenFree(REQUEST, {
				...buildSayInto(said),
				lock: fakeLock(0).lock,
				...roomy,
				render: (_request, err) => {
					err.write("left alone: drift\n");
					return { edges: null, rewrite: null };
				},
			});
			expect(said.at(-1)).toEqual({
				state: "skipped",
				why: "left alone: drift",
			});
		});

		it("stops waiting for the lock once its wrapper is gone", async () => {
			const said: unknown[] = [];
			const { lock, calls } = fakeLock(Number.POSITIVE_INFINITY);
			await renderWhenFree(REQUEST, {
				...buildSayInto(said),
				lock,
				...roomy,
				sleep: noSleep,
				alive: () => false,
				render: () => {
					throw new Error("rendered");
				},
			});
			expect(said).toEqual([{ state: "locked-out" }]);
			expect(calls.released).toBe(0);
		});

		it("answers failed on a render that throws", async () => {
			const said: unknown[] = [];
			await renderWhenFree(REQUEST, {
				...buildSayInto(said),
				lock: fakeLock(0).lock,
				...roomy,
				render: () => {
					throw new Error("no graph");
				},
			});
			expect(said.at(-1)).toEqual({ state: "failed", why: "no graph" });
		});
	});

	describe("startWaitRender, the wrapper's side", () => {
		const made: string[] = [];
		afterEach(() => {
			for (const dir of made.splice(0))
				fs.rmSync(dir, { recursive: true, force: true });
		});

		const buildChildScript = (body: string) => {
			const dir = mkScratchDir("wait-render-");
			made.push(dir);
			const script = path.join(dir, "child.js");
			fs.writeFileSync(
				script,
				`const fs = require("node:fs");
const send = (fd, text) => {
	const bytes = Buffer.from(text);
	for (let at = 0; at < bytes.length; ) at += fs.writeSync(fd, bytes, at);
};
const say = (line) => send(3, JSON.stringify(line) + "\\n");
const hand = (handover) => send(4, JSON.stringify(handover));
const request = JSON.parse(fs.readFileSync(0, "utf8"));
${body}
`,
			);
			return script;
		};

		it("waits at slot open for a child that is rendering, and takes its render", async () => {
			const script = buildChildScript(`say({ state: "rendering" });
setImmediate(() => {
	hand({ rewrite: { given: null, text: "t" }, edges: { "a.js": ["a.test.ts"] } });
	say({ state: "rendered", err: request.dir });
});`);
			const render = startWaitRender(SNAP_REQUEST, script);
			expect(await render.settle()).toEqual({
				state: "rendered",
				err: "/snap",
				rewrite: { given: null, text: "t" },
				edges: EDGES,
				renders: [],
			});
		});

		it("takes the child's renders, and none it cannot read (#7925)", async () => {
			const settled = (renders: string) =>
				startWaitRender(
					SNAP_REQUEST,
					buildChildScript(
						`hand({ rewrite: null, edges: { "a.js": ["a.test.ts"] } });
say({ state: "rendered", err: "", renders: ${renders} });`,
					),
				).settle();
			expect(
				await settled(
					'[{ ms: 1500, parsed: 2, files: 10 }, { ms: "fast", parsed: 2, files: 10 }]',
				),
			).toEqual({
				state: "rendered",
				err: "",
				rewrite: null,
				edges: EDGES,
				renders: [{ ms: 1500, parsed: 2, files: 10 }],
			});
			expect(await settled('"fast"')).toEqual({
				state: "rendered",
				err: "",
				rewrite: null,
				edges: EDGES,
				renders: [],
			});
		});

		const readBack = async (err: string) => {
			const answer = await startWaitRender(
				SNAP_REQUEST,
				buildChildScript(
					`hand({ rewrite: null, edges: {} });
say({ state: "rendered", err: ${err} });`,
				),
			).settle();
			if (answer.state !== "rendered") throw new Error(answer.state);
			return answer.err;
		};

		it("allocates in proportion to a one-line answer's size (#8485)", async () => {
			const measureAllocatedBytes = async (mb: number) => {
				const profiler = new v8.GCProfiler();
				const before = v8.getHeapStatistics().used_heap_size;
				profiler.start();
				const { length } = await readBack(`"x".repeat(${mb * 1e6})`);
				const grown = v8.getHeapStatistics().used_heap_size - before;
				expect(length).toBe(mb * 1e6);
				return profiler
					.stop()
					.statistics.reduce(
						(sum, { beforeGC, afterGC }) =>
							sum +
							beforeGC.heapStatistics.usedHeapSize -
							afterGC.heapStatistics.usedHeapSize,
						grown,
					);
			};
			const small = await measureAllocatedBytes(5);
			// measured: 8 times for a linear read, 61 for a quadratic one, #8485
			expect((await measureAllocatedBytes(40)) / small).toBeLessThan(16);
		});

		it("reads back whole a multi-byte character split across two chunks (#8485)", async () => {
			// guess, #8485: 600 kB takes about ten pipe reads, so some end inside a character
			const characters = 200_000;
			const text = await readBack(`"€".repeat(${characters})`);
			expect(text === "€".repeat(characters)).toBe(true);
		});

		it("answers failed where no temporary file opens, so the wrapper renders (#8666)", async () => {
			const script = buildChildScript("");
			vi.spyOn(os, "tmpdir").mockReturnValue("/proc/no-such-dir");
			const render = startWaitRender(SNAP_REQUEST, script);
			vi.restoreAllMocks();
			expect(await render.settle()).toEqual({
				state: "failed",
				why: expect.stringContaining("no file to render into would open"),
			});
			expect(render.discard()).toEqual([]);
		});

		it("answers failed on a render whose file is cut short", async () => {
			const script = buildChildScript(`send(4, '{"edges":{"a.js"');
say({ state: "rendered", err: "" });`);
			expect(await startWaitRender(SNAP_REQUEST, script).settle()).toEqual({
				state: "failed",
				why: "the render child's file would not read",
			});
		});

		it("withdraws at slot open a child still held behind another render", async () => {
			const script = buildChildScript(`say({ state: "locked-out" });
setInterval(() => {}, 1000);`);
			const render = startWaitRender(SNAP_REQUEST, script);
			expect(await render.settle()).toEqual({ state: "withdrawn" });
		});

		it("hands back a child's skip", async () => {
			const script = buildChildScript(`say({ state: "skipped", why: "low" });`);
			const render = startWaitRender(SNAP_REQUEST, script);
			expect(await render.settle()).toEqual({ state: "skipped", why: "low" });
		});

		it("kills the child of a wait that will not run", async () => {
			const script = buildChildScript(`say({ state: "rendering" });
setInterval(() => {}, 1000);`);
			const render = startWaitRender(SNAP_REQUEST, script);
			expect(render.discard()).toEqual([]);
			expect(await render.settle()).toEqual({
				state: "failed",
				why: "the render child exited without an answer",
			});
		});

		it("hands back on discard the renders a child already finished (#7925)", async () => {
			const render = startWaitRender(
				SNAP_REQUEST,
				buildChildScript(
					`hand({ rewrite: null, edges: { "a.js": ["a.test.ts"] } });
say({ state: "rendered", err: "", renders: [{ ms: 800, parsed: 0, files: 4 }] });`,
				),
			);
			expect(await render.settle()).toMatchObject({ state: "rendered" });
			expect(render.discard()).toEqual([{ ms: 800, parsed: 0, files: 4 }]);
		});
	});
});
