// @vitest-environment node

import { beforeEach, describe, expect, it } from "vitest";
import {
	buildFunction,
	commitAll,
	gate,
	git,
	put,
	runIn,
} from "./lib/jsdoc-any-testkit.ts";

describe("check-jsdoc-any --against <main's merge-base> --head HEAD, as CI runs it (#6265)", () => {
	const ci = () => {
		const base = String(git("merge-base", "HEAD", "main")).trim();
		return runIn(["--against", base, "--head", "HEAD"]);
	};
	const batch = (body: string) => {
		git("checkout", "-qb", "topic");
		put("scripts/held.js", body);
		commitAll();
		git("checkout", "-qb", "batch", "main");
		git("merge", "-q", "--no-ff", "-m", "batch", "topic");
	};

	beforeEach(() => {
		put("scripts/held.js", buildFunction("@param {any} a"));
		commitAll();
	});

	it("refuses a batch merge whose member adds one, though the merged-in parent carries it", async () => {
		batch(
			`${buildFunction("@param {any} a")}${buildFunction("@returns {*}", "g")}`,
		);

		const r = await ci();

		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"goes from 1 to 2 JSDoc `any`, adding scripts/held.js:6 `@returns {*}`.",
		);
		expect(r.out).toContain("Write `unknown` and narrow it before use");
	});

	it("passes a batch merge whose member adds none to a file already holding one", async () => {
		batch(`${buildFunction("@param {any} a")}// a later line\n`);

		const r = await ci();

		expect(r.status).toBe(0);
		expect(r.out).toContain("so HEAD did not cause one");
	});

	it("skips on main itself, where the merge-base is HEAD", async () => {
		const r = await ci();

		expect(r.status).toBe(0);
		expect(r.out).toContain(
			"no .js file the root tsconfig includes is touched",
		);
	});
});

describe("check-jsdoc-any --against HEAD on a repo's first commit", () => {
	beforeEach(() => {
		git("update-ref", "-d", "HEAD");
	});

	it("passes a first commit whose .js holds no JSDoc any", async () => {
		const r = await gate();
		expect(r.out).not.toMatch(/^BROKEN:/m);
		expect(r.status).toBe(0);
	});

	it("refuses a first commit whose .js holds one", async () => {
		put("scripts/b.js", buildFunction("@param {any} a"));
		git("add", "-A");
		const r = await gate();
		expect(r.out).toContain("scripts/b.js:1");
		expect(r.status).toBe(1);
	});
});
