// @vitest-environment node

import path from "node:path";
import { expect, it } from "vitest";
import {
	checkoutPerCase,
	commitIn,
	installHooks,
	isolatedLeft,
	landOnOrigin,
	main,
	parents,
	queueTip,
	run,
	runShowingHooks,
	worktree,
} from "./lib/session-checkout-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

checkoutPerCase();

const ROOT = path.resolve(__dirname, "..");

it("refuses a final tree two gates of the real hook refuse, printing both faults first and pushing nothing, the merge commit kept (#8106)", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(
		dir,
		{
			"mine.sh": "#!/bin/sh\nif true; then\n        echo hi\nfi\n",
			".husky/pre-commit.local":
				'printf "local: planted %s\\n" fault >&2\nexit 1\n',
		},
		"mine",
	);
	const theirs = landOnOrigin({ "theirs.txt": "t" });
	installHooks({
		"pre-commit": `WFC_PLUGIN_ROOT=${shellQuote(ROOT)} exec sh ${shellQuote(path.join(ROOT, ".husky", "pre-commit"))} "$@"`,
	});

	const r = runShowingHooks(dir, ["land"]);

	expect(r.status).toBe(1);
	const format = r.stderr.indexOf("the format gate refused this commit");
	const local = r.stderr.indexOf("local: planted fault");
	expect(format).toBeGreaterThan(-1);
	expect(local).toBeGreaterThan(format);
	expect(
		r.stderr.indexOf("the range run refused this ticket's merged tree"),
	).toBeGreaterThan(local);
	expect(r.stderr).toContain(
		"nothing was pushed, and any merge commit stays — fix the finding, commit, then land again",
	);
	expect(queueTip()).toBe("");
	expect(parents(dir, "HEAD")).toContain(theirs);
	expect(isolatedLeft(dir)).toEqual([]);
});
