// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { MIN, NOW } from "./repo-hold-fixture.ts";
import {
	at,
	dotGit,
	readFiled,
	repo,
	repoHoldsSandbox,
	serve,
	status,
	store,
	tick,
} from "./repo-holds-testkit.ts";

repoHoldsSandbox();

describe("the probe hold (#3860)", () => {
	describe("an outage (#3899)", () => {
		const OutageLine = "a hold rises at 15m";
		const setOriginUrl = (url: string) => {
			const config = dotGit("config");
			fs.writeFileSync(
				config,
				fs.readFileSync(config, "utf8").replace(/url = .*/, `url = ${url}`),
			);
		};
		const breakOrigin = () => setOriginUrl(at("gone"));
		const repairOrigin = () => setOriginUrl(path.join(repo, ".origin.git"));
		const outageFile = () => path.join(store(), "probe.outage");

		it("stops launches on each failing tick, raising no hold and filing no issue", () => {
			serve();
			breakOrigin();

			for (const now of [NOW, NOW + MIN]) {
				const { broken, text } = tick(now);

				expect(text).toContain(`probe failed in ${repo}: fetch origin:`);
				expect(text).toContain(OutageLine);
				expect(text).not.toContain("repo hold raised");
				expect(broken).toEqual([repo]);
			}
			expect(readFiled()).toHaveLength(0);
			expect(status(NOW + MIN)).toContain("holds:     none open");
		});

		it("reads a git that never answers the same way", () => {
			serve();
			vi.stubEnv("WFC_GIT", at("no-such-git"));

			const { broken, text } = tick();

			expect(text).toContain(`probe failed in ${repo}: fetch origin:`);
			expect(text).toContain(OutageLine);
			expect(text).not.toContain("repo hold raised");
			expect(broken).toEqual([repo]);
			expect(readFiled()).toHaveLength(0);
		});

		it("launches again the tick the fetch passes, with nothing filed", () => {
			serve();
			breakOrigin();
			tick();
			repairOrigin();

			const { broken, text } = tick(NOW + MIN);

			expect(text).not.toContain("probe failed");
			expect(broken).toEqual([]);
			expect(readFiled()).toHaveLength(0);
		});

		it("raises the hold and files its issue once it has lasted the window", () => {
			serve();
			breakOrigin();
			tick(NOW);
			tick(NOW + 10 * MIN);

			const { text } = tick(NOW + 15 * MIN);

			expect(text).toContain("repo hold raised: probe in");
			expect(readFiled()).toHaveLength(1);
			expect(status(NOW + 15 * MIN)).toContain("stops launches: yes");
		});

		it("begins anew after a fetch that passes", () => {
			serve();
			breakOrigin();
			tick(NOW);
			tick(NOW + 10 * MIN);
			repairOrigin();
			tick(NOW + 11 * MIN);
			breakOrigin();

			const { text } = tick(NOW + 16 * MIN);

			expect(text).toContain(OutageLine);
			expect(text).not.toContain("repo hold raised");
			expect(readFiled()).toHaveLength(0);
		});

		it("begins anew where no tick has seen the last one for the window", () => {
			serve();
			breakOrigin();
			tick(NOW);

			const { text } = tick(NOW + 16 * MIN);

			expect(text).toContain(OutageLine);
			expect(text).not.toContain("repo hold raised");
			expect(readFiled()).toHaveLength(0);
		});

		it("begins anew, logged, on a torn record", () => {
			serve();
			breakOrigin();
			tick(NOW);
			tick(NOW + 10 * MIN);
			fs.writeFileSync(outageFile(), "{ torn");

			const { text } = tick(NOW + 16 * MIN);

			expect(text).toContain("outage record torn, begun anew:");
			expect(text).toContain(OutageLine);
			expect(readFiled()).toHaveLength(0);
		});

		it("begins anew on a record that is not an object", () => {
			serve();
			breakOrigin();
			tick(NOW);
			tick(NOW + 10 * MIN);
			fs.writeFileSync(outageFile(), "null");

			const { text } = tick(NOW + 16 * MIN);

			expect(text).toContain(OutageLine);
			expect(readFiled()).toHaveLength(0);
		});

		it("raises at once where a ref fails too", () => {
			serve();
			breakOrigin();
			fs.writeFileSync(dotGit("refs/heads/main"), "");

			const { text } = tick();

			expect(text).toContain("repo hold raised: probe in");
			expect(readFiled()).toHaveLength(1);
		});

		it("keeps a hold already open, then clears it the tick the fetch passes", () => {
			serve();
			const main = fs.readFileSync(dotGit("refs/heads/main"));
			breakOrigin();
			fs.writeFileSync(dotGit("refs/heads/main"), "");
			tick(NOW);
			fs.writeFileSync(dotGit("refs/heads/main"), main);

			tick(NOW + MIN);
			expect(status(NOW + MIN)).toContain("stops launches: yes");

			repairOrigin();
			const { text } = tick(NOW + 2 * MIN);
			expect(text).toContain("repo hold cleared: probe in");
		});
	});
});
