import { spawnSync } from "node:child_process";

// CI's Vitest jobs install no pytest; a case needing a real one skips there.
export function hasPytest(): boolean {
	return (
		spawnSync("python3", ["-m", "pytest", "-n", "0", "--version"], {
			encoding: "utf8",
		}).status === 0
	);
}
