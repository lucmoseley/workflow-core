import { execFileSync } from "node:child_process";

export const SLICE = "app-trial.slice";
export const SHARED_MB = 6000; // guess, #8588

const UID = process.getuid?.();
export const cgroupOf = (scope) =>
	`/sys/fs/cgroup/user.slice/user-${UID}.slice/user@${UID}.service/app.slice/${SLICE}/${scope}`;

/** Every run and check of the trial, taken together, never holds more than SHARED_MB. */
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
