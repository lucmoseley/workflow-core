import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const REPO = path.resolve(import.meta.dirname, "..");
export const HOME =
	process.env.TRIAL_HOME ?? path.join(os.homedir(), "extreme-target-trial");
export const ITEMS = process.env.TRIAL_ITEMS ?? path.join(REPO, "items");

export const at = (...parts) => path.join(HOME, ...parts);

export function ensureHome() {
	for (const d of ["results", "transcripts", "runs", "vendor"])
		fs.mkdirSync(at(d), { recursive: true });
}

export const openModes = (dir) =>
	execFileSync("chmod", ["-R", "u+rwX", dir], { stdio: "ignore" });

export function removeTree(dir) {
	if (!fs.existsSync(dir)) return;
	try {
		openModes(dir);
		fs.rmSync(dir, { recursive: true, force: true });
	} catch (e) {
		console.error(`could not remove ${dir}: ${e.message}`);
	}
}
