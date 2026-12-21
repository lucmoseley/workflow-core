import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, vi } from "vitest";

// guess, #3917: squared, some 2.5e11 steps, far past the timeout a superlinear walk must trip
export const LONG_RUN = 500_000;

export let dir = "";
export let file = "";

export const useSecretsFile = () => {
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "env-file-"));
		file = path.join(dir, "secrets.env");
		vi.stubEnv("WFC_SECRETS_FILE", file);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		fs.rmSync(dir, { recursive: true, force: true });
	});
};
