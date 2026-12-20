import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { readStopGuardReason } from "./stop-guard-testkit.ts";

export const GUARD = path.join(__dirname, "..", "guard-priced-options.js");

export const box = { dir: "", sid: "" };

beforeEach(() => {
	box.dir = fs.mkdtempSync(path.join(os.tmpdir(), "founder-act-"));
	box.sid = `founder-act-${Math.random().toString(36).slice(2)}`;
});

afterEach(() => {
	fs.rmSync(box.dir, { recursive: true, force: true });
});

export const stop = (
	message: string,
	{ job = false, env }: { job?: boolean; env?: NodeJS.ProcessEnv } = {},
) => readStopGuardReason(GUARD, { ...box, message, job, env });

export const round = (a: string, { n = 1 } = {}) =>
	`❓ **Q${n}** — How should it land?\n\nRelation: rivals\n\n` +
	`(A) ${a}\nConfidence: 80% (70% - 90%). It is cheap.\n\n` +
	"(B) Leave it for now.\nConfidence: 20% (10% - 30%). Nothing moves.\n\n➡ (A).";

export const REFUSED =
	"puts a founder act in a question option without the literal";
