// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildArbiterCli,
	freshSandbox,
	live as liveSession,
} from "./lib/arbiter-testkit.ts";
import { mkScratchDir } from "./lib/git-fixture.ts";
import { freshenSnapshotTree, renderDrift } from "./lib/manifest-freshen.js";
import { dirs, isolateEach } from "./lib/run-vitest-testkit.ts";
import type { ClaimResult } from "./lib/script-claim.js";
import { EDGES_FILE } from "./lib/test-pass-marker.js";

isolateEach();

describe("the read-edge manifest a snapshot run brings up to date first (#1860)", () => {
	function trees(snapshot: string | null, shared: string | null) {
		const root = mkScratchDir("freshen-snapshot-");
		const home = mkScratchDir("freshen-home-");
		dirs.push(root, home);
		for (const [dir, text] of [
			[root, snapshot],
			[home, shared],
		] as const) {
			fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
			if (text !== null) fs.writeFileSync(path.join(dir, EDGES_FILE), text);
		}
		return { root, home };
	}
	const read = (dir: string) =>
		fs.readFileSync(path.join(dir, EDGES_FILE), "utf8");
	const rendered = { "docs/a.md": ["a.test.ts"] };
	function freshen(
		at: { root: string; home: string },
		claim: () => ClaimResult = () => ({ outcome: "claimed" }),
	) {
		const out: string[] = [];
		const err: string[] = [];
		const claimed: unknown[][] = [];
		freshenSnapshotTree(at.root, at.home, {
			render: () => rendered,
			session: "me",
			claimFn: (...args: unknown[]) => {
				claimed.push(args);
				return claim();
			},
			out: { write: (t: string) => out.push(t) },
			err: { write: (t: string) => err.push(t) },
		});
		return { out: out.join(""), err: err.join(""), claimed };
	}

	it("snapshots the read-edge extractor among the render code this process loaded (#5579)", () => {
		const home = path.resolve(__dirname, "..");
		const tree = fs.mkdtempSync(path.join(os.tmpdir(), "render-drift-"));
		fs.cpSync(
			path.join(home, "scripts", "lib"),
			path.join(tree, "scripts", "lib"),
			{
				recursive: true,
			},
		);
		expect(renderDrift(tree, home)).toBeNull();
		for (const rel of [
			"scripts/lib/read-edges-render.js",
			"scripts/lib/test-read-edges.js",
			"scripts/lib/read-edges-manifest.mts",
		]) {
			const file = path.join(tree, rel);
			const text = fs.readFileSync(file, "utf8");
			fs.writeFileSync(file, `${text}\n// changed\n`);
			expect(renderDrift(tree, home)).toBe(rel);
			fs.writeFileSync(file, text);
		}
		fs.rmSync(tree, { recursive: true, force: true });
	});

	it("writes both copies under the session's claim where the shared copy holds what the snapshot was given", () => {
		const at = trees("stale", "stale");
		const got = freshen(at);
		expect(read(at.root)).toContain('"docs/a.md"');
		expect(read(at.home)).toBe(read(at.root));
		expect(got.claimed).toEqual([
			[path.join(at.home, EDGES_FILE), "me", at.home],
		]);
		expect(got.out).toContain("brought up to date");
	});

	it("leaves the shared copy alone, saying so, where a neighbour's edit sits in it or the claim fails", () => {
		const edited = trees("stale", "a neighbour's edit");
		expect(freshen(edited).err).toContain(
			"holds an edit this run was not given",
		);
		expect(read(edited.home)).toBe("a neighbour's edit");
		expect(read(edited.root)).toContain('"docs/a.md"');
		const failed = trees("stale", "stale");
		expect(
			freshen(failed, () => ({
				outcome: "refused",
				why: "the arbiter exited 2",
			})).err,
		).toContain("the arbiter exited 2");
		expect(read(failed.home)).toBe("stale");
	});

	describe("against the real arbiter (#4403)", () => {
		const sb = freshSandbox();

		it("writes the shared copy and passes on the warning where a live neighbour holds it too", () => {
			const root = mkScratchDir("freshen-snapshot-");
			dirs.push(root);
			for (const dir of [root, sb.repo]) {
				fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
				fs.writeFileSync(path.join(dir, EDGES_FILE), "stale");
			}
			liveSession(sb, "edges-holder");
			expect(
				buildArbiterCli(sb).cli([
					"claim",
					path.join(sb.repo, EDGES_FILE),
					"edges-holder",
				]).status,
			).toBe(0);

			const err: string[] = [];
			freshenSnapshotTree(root, sb.repo, {
				render: () => rendered,
				session: "edges-writer",
				out: { write: () => true },
				err: { write: (t: string) => err.push(t) },
			});
			expect(err.join("")).toContain("is also held by session");
			expect(err.join("")).toContain("edges-holder");
			expect(read(sb.repo)).toBe(read(root));
		});
	});

	it("writes nothing and takes no claim where the snapshot's copy is already current", () => {
		const at = trees("stale", "stale");
		freshen(at);
		const again = freshen(at);
		expect(again.claimed).toEqual([]);
		expect(again.out + again.err).toBe("");
	});
});
