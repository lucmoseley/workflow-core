// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { dmesgBin } from "./dmesg-bin.mts";
import { ruffBin } from "./formatters.js";
import { gitleaksBin } from "./gitleaks-bin.mts";
import { psBin } from "./ps-bin.mts";
import { wevtutilBin } from "./windows-host.js";
import { wslBin } from "./wsl-version.js";

const RESOLVERS: [string, (env?: NodeJS.ProcessEnv) => string, string][] = [
	["WFC_GITLEAKS", gitleaksBin, "gitleaks"],
	["WFC_PS", psBin, "ps"],
	["WFC_DMESG", dmesgBin, "dmesg"],
	["WFC_RUFF", ruffBin, "ruff"],
	["WFC_WSL_EXE", wslBin, "/mnt/c/Windows/System32/wsl.exe"],
	["WFC_WEVTUTIL", wevtutilBin, "/mnt/c/Windows/System32/wevtutil.exe"],
];

afterEach(() => {
	vi.unstubAllEnvs();
});

describe.each(RESOLVERS)("%s resolver", (name, resolve, fallback) => {
	it("returns the var when process.env sets it", () => {
		vi.stubEnv(name, "/stub/bin");
		expect(resolve()).toBe("/stub/bin");
	});

	it("returns the default when the var is unset", () => {
		vi.stubEnv(name, undefined);
		expect(resolve()).toBe(fallback);
	});

	it("reads a passed env over process.env", () => {
		vi.stubEnv(name, "/process/bin");
		expect(resolve({ [name]: "/passed/bin" })).toBe("/passed/bin");
		expect(resolve({})).toBe(fallback);
	});
});
