import fs from "node:fs";
import { afterEach } from "vitest";

export const dirs: string[] = [];

export const buildFullScope = (over: Record<string, unknown> = {}) => ({
	modulesRun: 123,
	modulesTotal: 123,
	tests: 900,
	passed: 890,
	skipped: 10,
	failed: 0,
	nameFilter: null,
	fileFilters: [],
	...over,
});

export const buildCertificate = (over: Record<string, unknown> = {}) => ({
	sha: "a".repeat(40),
	at: "2026-08-21T08:00:00.000Z",
	dirtyAtStart: false,
	dirtyCount: 0,
	headMovedDuringRun: false,
	foreign: [],
	scope: buildFullScope(),
	...over,
});

export function setUpMarkerSandboxes(): void {
	afterEach(() => {
		while (dirs.length > 0)
			fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
	});
}
