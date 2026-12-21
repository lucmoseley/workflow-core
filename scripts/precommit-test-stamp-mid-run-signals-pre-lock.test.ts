// @vitest-environment node
// #5569

import { it } from "vitest";
import { checkSignalLeavesNoFile } from "./lib/precommit-test-stamp-testkit.ts";

it.each([
	["SIGINT", "group", "the pre-lock suite", "stub-mid.sh"],
	["SIGTERM", "process", "the pre-lock suite", "stub-mid.sh"],
] as const)(
	"leaves no file of its own in the git directory where %s reaches its %s during %s, and dies of it (#1680)",
	checkSignalLeavesNoFile,
);
