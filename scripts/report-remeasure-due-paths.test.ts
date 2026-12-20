// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { gitTrimmedIn } from "./lib/repo-tree-testkit.ts";
import {
	buildTicket,
	creates,
	fixture,
	flag,
	range,
	record,
	run,
	sha,
	TIER_LINE,
	trailerCheckout,
} from "./lib/report-remeasure-due-testkit.ts";

describe("the re-measure trigger", () => {
	it("reports a checkout whose config at origin/main will not read as unread, however its working copy reads (#3819)", () => {
		const fx = fixture({ hits: {} });
		trailerCheckout(fx, [{ file: "lib/secret.js" }]);
		const code = path.join(fx.root, "manta");
		const config = path.join(code, ".claude", "workflow-core.json");
		const good = fs.readFileSync(config, "utf8");
		fs.writeFileSync(config, "{ not json");
		gitTrimmedIn(code, "add", "-A");
		gitTrimmedIn(code, "commit", "-qm", "break the config");
		gitTrimmedIn(code, "push", "-q", "--no-verify", "origin", "HEAD:main");
		fs.writeFileSync(config, good);
		const r = run(fx);
		expect(r.code).toBe(0);
		expect(r.stderr).toMatch(
			/^UNREAD: o\/manta: could not read its commits' Review-Tier: trailers in \S+, so none is counted and none unrecorded reported — [^\n]+\n$/,
		);
	});

	it("reports a checkout whose origin git cannot fetch as unread (#3664, #3819)", () => {
		const fx = fixture({ hits: {} });
		trailerCheckout(fx, [{ file: "lib/secret.js" }]);
		execFileSync(
			"git",
			["remote", "set-url", "origin", `${fx.root}/gone.git`],
			{
				cwd: path.join(fx.root, "manta"),
			},
		);
		const r = run(fx);
		expect(r.code).toBe(0);
		expect(r.stderr).toMatch(
			/^UNREAD: o\/manta: could not read its commits' Review-Tier: trailers in \S+, so none is counted and none unrecorded reported — [^\n]+\n$/,
		);
	});

	it("reads a record whose shas are backticked, and a ticket's comments past the first 100", () => {
		const fx = fixture({
			hits: {
				"o/fleet": [
					buildTicket(1, range(1, 13), [
						record(14).replace(/([bec]\d{8})/g, "`$1`"),
					]),
					{
						number: 2,
						updated: "2026-11-02",
						comments: [
							TIER_LINE,
							...Array.from({ length: 100 }, () => "a comment"),
							record(15),
						],
					},
				],
			},
		});
		const r = run(fx);
		expect(r.stdout).toContain("15 counted commits");
		expect(flag(creates(fx)[0], "--body")).toContain(
			`- o/fleet#1: landed ${sha("c", 14)}, base ${sha("b", 14)}`,
		);
		expect(fx.calls()).toContainEqual([
			"api",
			"repos/o/fleet/issues/2/comments",
			"--paginate",
			"--slurp",
		]);
	});

	it("counts a record naming its reviewed paths beside ones naming none, and lists the paths (#1926)", () => {
		const fx = fixture({
			hits: {
				"o/fleet": [
					buildTicket(1, range(1, 14), [
						record(15).replace(
							/landed (\S+)/,
							"landed $1, paths `lib/pricing/quote.ts,lib/pricing/tax.ts`",
						),
					]),
				],
			},
		});
		const r = run(fx);
		expect(r.stdout).toContain("15 counted commits");
		const body = flag(creates(fx)[0], "--body");
		expect(body).toContain(
			`- o/fleet#1: landed ${sha("c", 15)}, base ${sha("b", 15)}, tree ${sha("e", 15)}, paths lib/pricing/quote.ts,lib/pricing/tax.ts; 1 fixed, ticketed or logged, 0 escaped`,
		);
		expect(body).toContain(
			`tree ${sha("e", 14)}; 1 fixed, ticketed or logged, 0 escaped`,
		);
	});

	const withPaths = record(15, undefined, undefined, "`lib/pricing/quote.ts`")
		.replace(sha("b", 15), sha("b", 16))
		.replace(sha("e", 15), sha("e", 16));

	it("keeps a later record's paths, with its ticket, base and tree, where an earlier record of the same commit named none (#2083)", () => {
		const fx = fixture({
			hits: {
				"o/fleet": [
					buildTicket(1, range(1, 15)),
					{
						number: 2,
						updated: "2026-11-02",
						comments: [TIER_LINE, withPaths],
					},
				],
			},
		});
		expect(run(fx).stdout).toContain("15 counted commits");
		expect(flag(creates(fx)[0], "--body")).toContain(
			`- o/fleet#2: landed ${sha("c", 15)}, base ${sha("b", 16)}, tree ${sha("e", 16)}, paths lib/pricing/quote.ts; 2 fixed, ticketed or logged, 0 escaped`,
		);
	});

	it("keeps an earlier record's paths, base and tree over a later pathless record of the same commit (#2083)", () => {
		const fx = fixture({
			hits: {
				"o/fleet": [buildTicket(1, range(1, 14), [withPaths, record(15)])],
			},
		});
		expect(run(fx).stdout).toContain("15 counted commits");
		expect(flag(creates(fx)[0], "--body")).toContain(
			`- o/fleet#1: landed ${sha("c", 15)}, base ${sha("b", 16)}, tree ${sha("e", 16)}, paths lib/pricing/quote.ts; 2 fixed, ticketed or logged, 0 escaped`,
		);
	});
});
