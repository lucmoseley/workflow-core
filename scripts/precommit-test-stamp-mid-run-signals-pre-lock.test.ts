// @vitest-environment node
// #8184

import { it } from "vitest";
import { expectSignalLeavesNoFile } from "./lib/precommit-test-stamp-testkit.ts";

it.each([
	["SIGINT", "group", "the pre-lock suite", "stub-mid.sh"],
	["SIGTERM", "process", "the pre-lock suite", "stub-mid.sh"],
] as const)(
	"leaves no file of its own in the git directory where %s reaches its %s during %s, and dies of it (#1680)",
	(signal, to, _during, hold) => expectSignalLeavesNoFile(signal, to, hold),
);
