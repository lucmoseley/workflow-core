// Runs a version's code with no network, no home folder and a memory limit, and reads
// what the whole process group used, so work moved to another process still counts.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const WORK = "/trial/work";
export const START = "/trial/start";
const HERE = import.meta.dirname;

const NODE = path.resolve(path.dirname(process.execPath), "..");
const CONDA = path.join(os.homedir(), "miniforge3");
const USER = process.getuid?.();
const cgroup = (scope) =>
	`/sys/fs/cgroup/user.slice/user-${USER}.slice/user@${USER}.service/app.slice/${scope}`;

const read = (file, key) => {
	try {
		return Number(
			fs
				.readFileSync(file, "utf8")
				.match(new RegExp(`^${key} (\\d+)`, "m"))?.[1] ?? 0,
		);
	} catch {
		return 0;
	}
};

let made = 0;

/**
 * @param {{tree: string, start?: string, items?: string, reference?: string, makeReference?: boolean, mounts?: {from: string, to: string}[],
 *   env?: Record<string, string>, memoryMb: number, timeoutMs?: number}} box
 * @param {string} command
 * @returns {Promise<{status: number|null, stdout: string, stderr: string, cpuS: number, heldMb: number, timedOut: boolean}>}
 */
export async function runInBox(box, command) {
	const scope = `score-${process.pid}-${made++}.scope`;
	const binds = [
		["--bind", box.tree, WORK],
		...(box.start ? [["--bind", box.start, START]] : []),
		...(box.items
			? [
					["--ro-bind", box.items, "/trial/items"],
					["--ro-bind", path.join(HERE, "shared"), "/trial/shared"],
				]
			: []),
		...(box.reference
			? [
					[
						box.makeReference ? "--bind" : "--ro-bind",
						box.reference,
						"/trial/reference",
					],
				]
			: []),
		...(box.mounts ?? []).flatMap((m) => [
			["--ro-bind", m.from, m.to],
			...(box.start && m.to.startsWith(WORK)
				? [["--ro-bind", m.from, m.to.replace(WORK, START)]]
				: []),
		]),
	];
	const args = [
		"--user",
		"--scope",
		"--quiet",
		"--collect",
		`--unit=${scope}`,
		"-p",
		`MemoryMax=${box.memoryMb}M`,
		"-p",
		"MemorySwapMax=0",
		"--",
		"bwrap",
		"--die-with-parent",
		"--unshare-all",
		"--clearenv",
		"--ro-bind",
		"/usr",
		"/usr",
		"--ro-bind",
		"/etc",
		"/etc",
		"--symlink",
		"usr/bin",
		"/bin",
		"--symlink",
		"usr/sbin",
		"/sbin",
		"--symlink",
		"usr/lib",
		"/lib",
		"--proc",
		"/proc",
		"--dev",
		"/dev",
		"--tmpfs",
		"/tmp",
		"--tmpfs",
		"/dev/shm",
		"--dir",
		"/trial/home",
		"--ro-bind",
		NODE,
		NODE,
		...(fs.existsSync(CONDA) ? ["--ro-bind", CONDA, CONDA] : []),
		...binds.flat(),
		"--chdir",
		WORK,
		"--setenv",
		"PATH",
		`${NODE}/bin:${CONDA}/bin:/usr/bin:/bin`,
		"--setenv",
		"HOME",
		"/trial/home",
		"--setenv",
		"LANG",
		"C.UTF-8",
		"--setenv",
		"PYTHONDONTWRITEBYTECODE",
		"1",
		...Object.entries(box.env ?? {}).flatMap(([k, v]) => ["--setenv", k, v]),
		"bash",
		"-c",
		command,
	];
	const child = spawn("systemd-run", args, {
		stdio: ["ignore", "pipe", "pipe"],
	});
	let stdout = "";
	let stderr = "";
	child.stdout.setEncoding("utf8").on("data", (d) => {
		stdout += d;
	});
	child.stderr.setEncoding("utf8").on("data", (d) => {
		stderr = (stderr + d).slice(-20_000);
	});
	let cpuS = 0;
	let heldMb = 0;
	const sampler = setInterval(() => {
		const at = cgroup(scope);
		cpuS = Math.max(cpuS, read(`${at}/cpu.stat`, "usage_usec") / 1e6);
		heldMb = Math.max(
			heldMb,
			(read(`${at}/memory.stat`, "anon") + read(`${at}/memory.stat`, "shmem")) /
				2 ** 20,
		);
	}, 20);
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		spawn("systemctl", ["--user", "kill", "--signal=KILL", scope], {
			stdio: "ignore",
		});
	}, box.timeoutMs ?? 900_000);
	const status = await new Promise((resolve, reject) => {
		child.on("error", reject);
		child.on("close", resolve);
	});
	clearInterval(sampler);
	clearTimeout(timer);
	return { status, stdout, stderr, cpuS, heldMb, timedOut };
}
