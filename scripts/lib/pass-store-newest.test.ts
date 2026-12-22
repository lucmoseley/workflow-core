// @vitest-environment node
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { listingId } from "./listing-id.js";
import {
	A,
	B,
	cachedOf,
	git,
	heldAtHead,
	removeScratchDirsAfterEach,
	repo,
	rewrite,
	run,
	shardOf,
	write,
} from "./pass-store-repo-testkit.ts";
import { type Audit, NO_READS } from "./pass-store-testkit.ts";

removeScratchDirsAfterEach();

describe("the newest result on the same content decides", () => {
	it("a newer fail voids an older pass", () => {
		const dir = repo();
		run(dir, [A]);
		run(dir, [A], { failing: [A] });
		expect(cachedOf(dir, [A])).toEqual([]);
	});

	it("a newer pass caches over an older fail", () => {
		const dir = repo();
		run(dir, [A], { failing: [A] });
		run(dir, [A]);
		expect(cachedOf(dir, [A])).toEqual([A]);
	});

	it("an older fail on other content leaves the newer pass standing", () => {
		const dir = repo();
		write(dir, "lib.js", "broken\n");
		run(dir, [A], { failing: [A] });
		write(dir, "lib.js", "lib.js v0\n");
		run(dir, [A]);
		expect(cachedOf(dir, [A])).toEqual([A]);
	});

	describe("a red file whose inputs are unknown (#4790 pass 3)", () => {
		const Doubt = { doubt: "its process left no audit log" };

		it("voids an older pass on the same content, until a newer pass", () => {
			const dir = repo();
			run(dir, [A]);
			expect(cachedOf(dir, [A])).toEqual([A]);
			expect(run(dir, [A], { failing: [A], audits: { [A]: Doubt } })).toBe(1);
			expect(cachedOf(dir, [A])).toEqual([]);

			run(dir, [A]);
			expect(cachedOf(dir, [A])).toEqual([A]);
		});

		it.each([
			["a module it imports", "lib.js"],
			["a file every test shares", "vitest.setup.ts"],
			["a document the manifest maps to it", "doc.md"],
		])(
			"leaves the older pass standing where %s shows the red ran on other content",
			(_what, input) => {
				const dir = repo();
				run(dir, [A]);
				write(dir, input, "broken\n");
				expect(run(dir, [A], { failing: [A], audits: { [A]: Doubt } })).toBe(1);
				expect(cachedOf(dir, [A])).toEqual([]);
				git(dir, "checkout", "-q", input);
				expect(cachedOf(dir, [A])).toEqual([A]);
			},
		);

		it("voids the older pass over an input rewritten while the red run ran, whose content then nothing tells", () => {
			const dir = repo();
			run(dir, [A]);
			const during = () => write(dir, "lib.js", "left behind by the run\n");
			expect(run(dir, [A], { failing: [A], during })).toBe(1);
			git(dir, "checkout", "-q", "lib.js");
			expect(cachedOf(dir, [A])).toEqual([]);
		});

		it("voids the older pass on a shadowing path the red run may have loaded, gone once the run ended and back (#4790 pass 3)", () => {
			const dir = repo();
			write(dir, "lib.js", 'require("./data");\n');
			write(dir, "data.json", "{}\n");
			write(dir, "data.js", "v0\n");
			git(dir, "add", "-A");
			git(dir, "commit", "-q", "-m", "data");
			run(dir, [A]);
			expect(cachedOf(dir, [A])).toEqual([A]);
			const during = () => fs.rmSync(path.join(dir, "data.js"));
			expect(run(dir, [A], { failing: [A], during })).toBe(1);
			git(dir, "checkout", "-q", "data.js");
			expect(cachedOf(dir, [A])).toEqual([]);
		});

		it("keys nothing reached through a file rewritten while the red run ran", () => {
			const dir = repo();
			write(dir, "far.js", "far.js v0\n");
			git(dir, "add", "-A");
			git(dir, "commit", "-q", "-m", "far");
			run(dir, [A]);
			write(dir, "far.js", "far.js v1\n");
			const during = () => write(dir, "lib.js", 'require("./far.js");\n');
			expect(run(dir, [A], { failing: [A], during })).toBe(1);
			git(dir, "checkout", "-q", "lib.js", "far.js");
			expect(cachedOf(dir, [A])).toEqual([]);
		});

		it.each([
			["was rewritten while its red run ran", false],
			["may have been, nothing having watched the run", true],
		])(
			"voids the older pass at any content of a test file that %s",
			(_why, unwatched) => {
				const dir = repo();
				run(dir, [A]);
				write(dir, A, "left behind by the run\n");
				const how = unwatched
					? { steadiness: null }
					: { during: () => rewrite(dir, A) };
				expect(run(dir, [A], { failing: [A], ...how })).toBe(1);
				git(dir, "checkout", "-q", A);
				expect(cachedOf(dir, [A])).toEqual([]);
			},
		);

		it("voids the older pass where a git answer the red run saw had moved once the run ended, and is back (#4790 pass 3)", () => {
			const dir = repo();
			git(dir, "branch", "other");
			const seen = git(dir, "rev-parse", "other");
			const askedGit: Audit = {
				reads: {
					...NO_READS,
					git: [
						{
							cwd: ".",
							args: ["rev-parse", "other"],
							answer: `0:${createHash("sha1").update(`${seen}\n`).digest("hex")}`,
						},
					],
				},
			};
			run(dir, [A], { audits: { [A]: askedGit } });
			expect(cachedOf(dir, [A])).toEqual([A]);

			git(dir, "commit", "-q", "--allow-empty", "-m", "two");
			git(dir, "update-ref", "refs/heads/other", "HEAD");
			const red = { failing: [A], during: () => rewrite(dir, "lib.js") };
			expect(run(dir, [A], { ...red, audits: { [A]: askedGit } })).toBe(1);
			git(dir, "update-ref", "refs/heads/other", seen);
			expect(cachedOf(dir, [A])).toEqual([]);
		});

		it("voids the older pass where a tree the red run walked listed otherwise once the run ended, and is back (#4790 pass 3)", () => {
			const dir = repo();
			const walked: Audit = { reads: { ...NO_READS, trees: ["docs"] } };
			write(dir, "docs/one.md", "one\n");
			git(dir, "add", "-A");
			git(dir, "commit", "-q", "-m", "docs");
			run(dir, [A], { audits: { [A]: walked } });
			expect(cachedOf(dir, [A])).toEqual([A]);

			const during = () => {
				write(dir, "docs/late.md", "late\n");
				git(dir, "add", "docs/late.md");
				rewrite(dir, "lib.js");
			};
			const red = { failing: [A], during };
			expect(run(dir, [A], { ...red, audits: { [A]: walked } })).toBe(1);
			git(dir, "rm", "-q", "-f", "docs/late.md");
			expect(cachedOf(dir, [A])).toEqual([]);
		});

		it("leaves the older pass standing where a listing the red run made shows it ran on other content", () => {
			const dir = repo();
			write(dir, "docs/one.md", "one\n");
			git(dir, "add", "-A");
			git(dir, "commit", "-q", "-m", "docs");
			const buildListed = (): Audit => ({
				reads: {
					...NO_READS,
					lists: { docs: listingId(fs.readdirSync(path.join(dir, "docs"))) },
				},
			});
			run(dir, [A], { audits: { [A]: buildListed() } });

			write(dir, "docs/two.md", "two\n");
			git(dir, "add", "docs/two.md");
			const red = { failing: [A], during: () => rewrite(dir, "lib.js") };
			expect(run(dir, [A], { ...red, audits: { [A]: buildListed() } })).toBe(1);
			expect(cachedOf(dir, [A])).toEqual([]);
			git(dir, "rm", "-q", "-f", "docs/two.md");
			expect(cachedOf(dir, [A])).toEqual([A]);
		});

		it("lets no voiding row that names a pass decide", () => {
			const dir = repo();
			run(dir, [A], { failing: [A], audits: { [A]: Doubt } });
			const line = JSON.parse(fs.readFileSync(shardOf(dir, A), "utf8"));
			line.files[0].outcome = "pass";
			fs.writeFileSync(shardOf(dir, A), `${JSON.stringify(line)}\n`);
			expect(cachedOf(dir, [A])).toEqual([]);
		});

		it.each([
			["nothing audited the run", () => ({ audits: null })],
			["nothing watched the run", () => ({ steadiness: null })],
			[
				"HEAD moved while the run ran, the tree settled",
				(dir: string) => ({
					during: () => git(dir, "commit", "-q", "--allow-empty", "-m", "mid"),
				}),
			],
		])("voids the older pass where %s", (_why, how) => {
			const dir = repo();
			run(dir, [A]);
			expect(run(dir, [A], { failing: [A], ...how(dir) })).toBe(1);
			expect(cachedOf(dir, [A])).toEqual([]);
		});

		it("voids the older pass where a module on its reach will not read", () => {
			const dir = repo();
			write(dir, A, 'require("./deep.js");\n');
			write(dir, "scripts/deep.js", "module.exports = 1;\n");
			git(dir, "add", "-A");
			git(dir, "commit", "-q", "-m", "deep");
			run(dir, [A]);
			expect(cachedOf(dir, [A])).toEqual([A]);
			const deep = path.join(dir, "scripts/deep.js");
			fs.chmodSync(deep, 0o000);
			try {
				expect(run(dir, [A], { failing: [A] })).toBe(1);
			} finally {
				fs.chmodSync(deep, 0o644);
			}
			expect(cachedOf(dir, [A])).toEqual([]);
		});

		it("is no evidence of a red at a commit: the older pass still answers there", () => {
			const dir = repo();
			run(dir, [A]);
			run(dir, [A], { failing: [A], audits: { [A]: Doubt } });
			expect(heldAtHead(dir)).toMatchObject({ red: false });
		});

		it("still records a red file's own inputs where they are known", () => {
			const dir = repo();
			run(dir, [A]);
			run(dir, [A], { failing: [A] });
			expect(heldAtHead(dir)).toMatchObject({ red: true });
			write(dir, "lib.js", "fixed\n");
			run(dir, [A]);
			git(dir, "checkout", "-q", "lib.js");
			expect(cachedOf(dir, [A])).toEqual([]);
		});
	});

	it("a file that passed inside a red run caches; the red one runs", () => {
		const dir = repo();
		run(dir, [A, B], { failing: [B] });
		expect(cachedOf(dir, [A, B])).toEqual([A]);
	});
});
