// @vitest-environment node

import { describeStoppedAfter } from "./lib/record-ruling-rerun-testkit.ts";

describeStoppedAfter([
	["the keys are written", ".claude/rulings/keys.json", "R12-2"],
	["the retired ids are written", ".claude/rulings/retired.json", "R12-2"],
	["the register is written", ".claude/rulings/register.jsonl", "R12-1"],
	["the question is paid", ".claude/rulings/paid.jsonl", "R12-1"],
]);
