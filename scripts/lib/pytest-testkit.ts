import { spawnSync } from "node:child_process";

export function hasPytest(): boolean {
	return (
		spawnSync("python3", ["-m", "pytest", "-n", "0", "--version"], {
			encoding: "utf8",
		}).status === 0
	);
}
