import { execFileSync } from "node:child_process";
import fs from "node:fs";

export const SLICE = "app-trial.slice";
export const SHARED_MB = 6000; // guess, #8588

const UID = process.getuid?.();
const SLICE_DIR = `/sys/fs/cgroup/user.slice/user-${UID}.slice/user@${UID}.service/app.slice/${SLICE}`;
export const cgroupOf = (scope) => `${SLICE_DIR}/${scope}`;

export function readSharedOoms() {
	try {
		const text = fs.readFileSync(`${SLICE_DIR}/memory.events.local`, "utf8");
		return Number(/^oom (\d+)$/m.exec(text)?.[1] ?? 0);
	} catch {
		return 0;
	}
}

export function capTogether() {
	const user = (...args) =>
		execFileSync("systemctl", ["--user", ...args], { encoding: "utf8" });
	user("start", SLICE);
	user(
		"set-property",
		"--runtime",
		SLICE,
		`MemoryMax=${SHARED_MB}M`,
		"MemorySwapMax=0",
	);
	const bytes = user("show", SLICE, "--property=MemoryMax", "--value").trim();
	if (Number(bytes) !== SHARED_MB * 2 ** 20)
		throw new Error(`${SLICE} has no shared memory limit: ${bytes}`);
}
