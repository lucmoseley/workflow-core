// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildLanderTreePrefix } from "./lib/lander-tree.mts";
import { branchWith, killedLander } from "./lib/lander-tree-testkit.ts";
import {
	git,
	HOUR,
	holdProcess,
	main,
	reap,
	reapPerCase,
	registered,
	tmp,
} from "./lib/session-checkout-reap-testkit.ts";

reapPerCase();

const addTree = (name: string) => {
	const dir = path.join(tmp, name);
	git(main, "worktree", "add", "-q", "--detach", dir);
	return dir;
};

describe("a queue lander's throwaway worktree (#8646)", () => {
	it.each([["merge" as const], ["registry" as const]])(
		"is removed, registration included, once its %s lander is killed",
		(use) => {
			branchWith(main, "queued", "queued.txt");
			const tree = killedLander(main, use, {
				branch: use === "merge" ? "queued" : null,
				tmp,
			});
			expect(registered()).toContain(tree);

			const r = reap();

			expect(r.status, r.stderr).toBe(0);
			expect(r.stderr).toContain(
				`removed dead lander's worktree: ${path.basename(tree)}`,
			);
			expect(registered()).not.toContain(tree);
			expect(fs.existsSync(tree)).toBe(false);
		},
	);

	it("stands while its lander is alive", () => {
		const tree = addTree(
			`${buildLanderTreePrefix("queue-lander", "merge")}abc123`,
		);
		fs.writeFileSync(path.join(tree, "mid-gate.txt"), "writing\n");

		const r = reap();

		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr).not.toContain("lander");
		expect(registered()).toContain(tree);
	});

	it("stands while a process its dead lander left still works in it", () => {
		const tree = killedLander(main, "merge", { branch: null, tmp });
		holdProcess(tree);

		const r = reap();

		expect(r.status, r.stderr).toBe(0);
		expect(registered()).toContain(tree);
	});

	it.each([
		["an untracked file", "new.txt", false],
		["an unstaged edit", "package.json", false],
		["a staged change no merge made", "package.json", true],
	])("is reported, not removed, where it holds %s", (why, file, staged) => {
		const tree = killedLander(main, "merge", { branch: null, tmp });
		fs.writeFileSync(path.join(tree, file), "by hand\n");
		if (staged) git(tree, "add", file);

		const r = reap();

		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr).toContain(
			`kept lander worktree: ${tree} — it holds ${why}`,
		);
		expect(registered()).toContain(tree);
	});

	it("is left and reported where its name records no maker, once under --changes-only", () => {
		const tree = addTree("queue-lander-merge-2kGNML");

		const first = reap(HOUR, "--changes-only");
		const second = reap(HOUR, "--changes-only");

		expect(first.stderr).toContain(`kept lander worktree: ${tree} — its name`);
		expect(second.stderr).not.toContain("kept lander worktree");
		expect(registered()).toContain(tree);
	});
});
