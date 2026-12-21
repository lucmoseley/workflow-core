import { spawnSync } from "node:child_process";

export function hasPytestWith(...flags: string[]): boolean {
	return (
		spawnSync("python3", ["-m", "pytest", ...flags, "--version"], {
			encoding: "utf8",
		}).status === 0
	);
}
