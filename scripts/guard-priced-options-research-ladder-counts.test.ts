// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	append,
	bash,
	CLOSE_ROUND,
	call,
	otherQualifying,
	type Rung,
	refuseOnce,
	stop,
} from "./lib/research-ladder-testkit.ts";

describe("qualifying calls", () => {
	it.each([
		[
			"gh search issues on a corpus tracker",
			"rulings",
			'gh search issues --repo acme/core "x"',
		],
		[
			"gh search issues naming no repo",
			"rulings",
			"gh search issues retry limit",
		],
		[
			"gh search issues by repo: qualifier",
			"rulings",
			'gh search issues "repo:acme/inherited x"',
		],
		[
			"gh search issues by --owner",
			"rulings",
			"gh search issues --owner acme x",
		],
		[
			"gh search issues --state closed",
			"rulings",
			"gh search issues --state closed x",
		],
		[
			"gh issue list --state all --search",
			"rulings",
			'gh issue list --state all --search "x"',
		],
		[
			"gh issue list -s closed -S",
			"rulings",
			"gh issue list -s closed -S x --repo acme/core",
		],
		[
			"gh issue list --state=all --search=",
			"rulings",
			"gh issue list --state=all --search=x",
		],
		["a search after cd &&", "rulings", 'cd /x && gh search issues "y" | head'],
		["a search behind timeout", "rulings", "timeout 30 gh search issues x"],
		["a search behind watch", "rulings", "watch -n 2 gh search issues x"],
		[
			"a search inside $(…)",
			"rulings",
			'hits=$(gh issue list --state all --search "x") && echo "$hits"',
		],
		[
			"a search inside a quoted $(…)",
			"rulings",
			'hits="$(gh issue list --state all --search "x")" && echo "$hits"',
		],
		[
			"a search inside backticks",
			"rulings",
			'hits=`gh search issues x` && echo "$hits"',
		],
		[
			"gh's own -R before the command word",
			"rulings",
			"gh -R acme/core issue list --state all -S x",
		],
		[
			"gh's own -R before search issues",
			"rulings",
			"gh -R acme/core search issues x",
		],
		[
			"gh's own --repo= before the command word, quoted (#4268)",
			"rulings",
			'gh "--repo=acme/core" issue list --state all -S x',
		],
		[
			"a -R expanding from a literal for-loop list (#4945)",
			"rulings",
			'for r in other core; do gh issue list -R acme/$r --state all --search "x"; done',
		],
		[
			"a braced loop variable, the loop over lines (#4945)",
			"rulings",
			"for r in other core\ndo\n  gh search issues --repo acme/$" +
				"{r} x\ndone",
		],
		[
			"a -R built from two nested loops' variables (#6360)",
			"rulings",
			"for o in acme; do for r in core; do gh issue list -R $o/$r --state all -S x; done; done",
		],
		[
			"a loop variable inside a body that defines a function (#6360)",
			"rulings",
			"for r in core; do f() { :; }; gh issue list -R acme/$r --state all -S x; done",
		],
		[
			"a loop variable beside a function keyword definition (#6360)",
			"rulings",
			"for r in core; do gh issue list -R acme/$r --state all -S x; done; if true; then function f { :; }; fi",
		],
		[
			"a gh call a heredoc-fed shell runs (#6689)",
			"rulings",
			"bash <<OUT\ngh search issues --repo acme/core x\nOUT",
		],
	])("counts %s", (_name, rung, command) => {
		refuseOnce();
		append(...otherQualifying(rung as Rung), bash(command));
		expect(stop(CLOSE_ROUND)).toBe("");
	});

	it.each([
		["WebFetch", "web", call("WebFetch", { url: "https://x.test" })],
		[
			"Task, the subagent tool's older name",
			"subagent",
			call("Task", { prompt: "p" }),
		],
	])("counts %s", (_name, rung, line) => {
		refuseOnce();
		append(...otherQualifying(rung as Rung), line);
		expect(stop(CLOSE_ROUND)).toBe("");
	});
});
