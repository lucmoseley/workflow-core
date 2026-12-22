import path from "node:path";
import { RUFF_INSTALL } from "./formatters.js";
import {
	registerTempCleanup,
	stagedRepo,
	type TempRepo,
} from "./precommit-gate-harness.js";
import { type RuffFailure, writeFailingRuffStub } from "./ruff-testkit.ts";

// code-edges loads: ../check-format-staged.js
export const CHECKER = path.join(__dirname, "..", "check-format-staged.js");
const temps = registerTempCleanup();

export const SH_OK = "if true; then\n  echo x\nfi\n";
export const SH_BAD = "if true; then\n\techo x\nfi\n";
export const PY_OK = 'print("x")\n';
export const PY_BAD = "print( 'x' )\n";
export const WAY_OUT = `Fix its config, or reinstall it: ${RUFF_INSTALL}`;

export function writeFailingRuff(r: TempRepo, failure: RuffFailure): string {
	const file = path.join(r.root, "ruff-stub");
	writeFailingRuffStub(file, failure);
	return file;
}

export function buildRepo(staged: Record<string, string>): TempRepo {
	return stagedRepo("format-staged-", temps, {}, staged);
}
