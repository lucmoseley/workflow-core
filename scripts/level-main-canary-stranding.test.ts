// @vitest-environment node
import { expect, it } from "vitest";
import { renderOutcome } from "./lib/level-main.js";
import {
	buildCanary,
	freshLevelSandbox,
	git,
} from "./lib/level-main-testkit.ts";

const lv = freshLevelSandbox();
const { sb, landOnMain, pass } = lv;
const { seedCanary, startSession, canaryPasses, live } = buildCanary(lv);

it("does not fast-forward where the target canary still refuses a re-marked session, and names the session", () => {
	seedCanary();
	startSession("s-live");
	const before = git(sb.main, "rev-parse", "HEAD");
	landOnMain({
		"scripts/self-plugin-canary.sh":
			"#!/usr/bin/env bash\necho 'cannot start' >&2\nexit 2\n",
	});

	const o = pass({ listSessions: live("s-live") });

	expect(o).toMatchObject({
		status: "stranding",
		stranded: [
			{ sessionId: "s-live", projectDir: sb.worktree, refusal: "cannot start" },
		],
	});
	const lines = renderOutcome(o, Date.now());
	expect(lines[0]).toMatch(
		/^refused: \S+ changes the self-plugin canary, which would still refuse 1 live session\(s\)/,
	);
	expect(lines[1]).toBe(`  session s-live in ${sb.worktree} — cannot start`);
	expect(git(sb.main, "rev-parse", "HEAD")).toBe(before);
	expect(canaryPasses("s-live")).toBe(true);
});

it("does not fast-forward a canary change where the live sessions cannot be listed", () => {
	seedCanary();
	const before = git(sb.main, "rev-parse", "HEAD");
	landOnMain({ "scripts/lib/script-path.sh": "# changed\n" });

	const o = pass({ listSessions: () => ({ why: "the oracle is down" }) });

	expect(o).toMatchObject({ status: "stranding", why: "the oracle is down" });
	expect(renderOutcome(o, Date.now())[0]).toMatch(
		/^refused: .* the re-mark it owes the live sessions could not run, so main was not moved .*: the oracle is down$/,
	);
	expect(git(sb.main, "rev-parse", "HEAD")).toBe(before);
});

it("does not fast-forward a canary that sources a file in a form the re-mark cannot follow", () => {
	const files = seedCanary();
	const canary = "scripts/self-plugin-canary.sh";
	const before = git(sb.main, "rev-parse", "HEAD");
	landOnMain({
		[canary]: (files[canary] ?? "").replace(
			"set -uo pipefail\n",
			'set -uo pipefail\n. "$here"/lib/extra.sh\n',
		),
	});

	expect(pass({ listSessions: live() })).toMatchObject({
		status: "stranding",
		why: `${canary} sources "$here"/lib/extra.sh, which the re-mark cannot follow`,
	});
	expect(git(sb.main, "rev-parse", "HEAD")).toBe(before);
});
