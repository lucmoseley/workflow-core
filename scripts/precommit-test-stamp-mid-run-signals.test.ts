// @vitest-environment node
// #5569

import { it } from "vitest";
import { checkSignalLeavesNoFile } from "./lib/precommit-test-stamp-testkit.ts";

it.each([
	["SIGINT", "process", "git commit", "stub-in-hook.sh"],
	["SIGTERM", "group", "git commit", "stub-in-hook.sh"],
	["SIGTERM", "process tree", "git commit", "stub-in-hook.sh"],
	["SIGKILL", "group", "git commit", "stub-in-hook.sh"],
] as const)(
	"leaves no file of its own in the git directory where %s reaches its %s during %s, and dies of it (#1680)",
	checkSignalLeavesNoFile,
);
