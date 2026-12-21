import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach } from "vitest";
import { runInProcess } from "./run-in-process.js";

export const SCRIPT = path.join(__dirname, "..", "checker-new-faults.js");
export const ROOT = path.join(__dirname, "..", "..");

const temps: string[] = [];

export function tempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	temps.push(dir);
	return dir;
}

export function tempsPerCase(): void {
	afterEach(() => {
		for (const t of temps.splice(0))
			fs.rmSync(t, { recursive: true, force: true });
	});
}

export function run(
	profile: string,
	staged: unknown,
	baseline: unknown,
): { code: number; out: string; err: string } {
	const dir = tempDir("checker-new-faults-");
	const write = (name: string, body: unknown) => {
		const abs = path.join(dir, name);
		fs.writeFileSync(
			abs,
			typeof body === "string" ? body : JSON.stringify(body),
		);
		return abs;
	};
	const r = runInProcess(SCRIPT, [
		profile,
		write("staged.json", staged),
		write("baseline.json", baseline),
	]);
	return { code: r.status, out: r.stdout, err: r.stderr };
}

export const CHECKER_ENV = {
	...process.env,
	CLAUDE_PROJECT_DIR: ROOT,
	GITHUB_ACTIONS: "",
};
