// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	append,
	bash,
	CLOSE_ROUND,
	call,
	otherQualifying,
	RUNG,
	refuseOnce,
	stop,
} from "./lib/research-ladder-testkit.ts";

describe("qualifying calls", () => {
	it.each([
		["gh issue list --search, open by default", "gh issue list --search x"],
		["gh issue list --state open", "gh issue list --state open --search x"],
		["gh issue list with no search", "gh issue list --state all"],
		["gh search issues --state open", "gh search issues --state open x"],
		["gh search issues is:open", 'gh search issues "is:open x"'],
		["gh search issues off the corpus", "gh search issues --repo other/repo x"],
		[
			"gh issue list off the corpus",
			"gh issue list --state all -S x -R other/repo",
		],
		["gh issue view", "gh issue view 12"],
		["a search quoted in an echo", "echo 'gh search issues x'"],
		["a search as an unquoted echo's words", "echo gh search issues x"],
		["a search in a heredoc body", "cat <<'EOF'\ngh search issues x\nEOF"],
		[
			"gh's own -R off the corpus",
			"gh -R other/repo issue list --state all -S x",
		],
		[
			"a for-loop list off the corpus",
			"for r in a b; do gh issue list -R other/$r --state all -S x; done",
		],
		[
			"a for-loop list that is not literal",
			"for r in $(cat repos); do gh issue list -R acme/$r --state all -S x; done",
		],
		[
			"a loop variable read after its done",
			"for r in core; do :; done; gh issue list -R acme/$r --state all -S x",
		],
	])("does not count %s for past rulings", (_name, command) => {
		refuseOnce();
		append(...otherQualifying("rulings"), bash(command));
		expect(stop(CLOSE_ROUND)).toContain(RUNG.rulings);
	});

	it("does not count a local read of vendor code for the web", () => {
		refuseOnce();
		append(
			...otherQualifying("web"),
			call("Read", { file_path: "/x/node_modules/vitest/README.md" }),
			bash("cat node_modules/vitest/dist/index.js"),
		);
		expect(stop(CLOSE_ROUND)).toContain(RUNG.web);
	});
});
