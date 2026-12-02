// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildMeminfo } from "./lib/meminfo-fake";

const HOOK = path.resolve(__dirname, "machine-figures.sh");

const MEMINFO = buildMeminfo({
	availableMb: 5000,
	swapTotalMb: 2048,
	swapFreeMb: 2048,
});

let dir: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "machine-figures-"));
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

interface Stubs {
	uname?: string | null;
	nproc?: string | null;
	meminfo?: string | null;
	node?: string | null;
	hook?: string;
	fsRoot?: string;
	powershell?: string;
}

const figures = ({
	uname = "aarch64",
	nproc = "8",
	meminfo = MEMINFO,
	node = "v24.18.0",
	hook = HOOK,
	fsRoot = dir,
	powershell = "",
}: Stubs = {}) => {
	const stub = (name: string, out: string | null) => {
		const file = path.join(dir, name);
		fs.writeFileSync(
			file,
			out === null ? "#!/bin/sh\nexit 1\n" : `#!/bin/sh\necho '${out}'\n`,
			{ mode: 0o755 },
		);
		return file;
	};
	const meminfoPath = path.join(dir, "meminfo");
	if (meminfo !== null) fs.writeFileSync(meminfoPath, meminfo);
	const r = spawnSync("bash", [hook], {
		env: {
			...process.env,
			WFC_NODE: stub("node", node),
			WFC_UNAME: stub("uname", uname),
			WFC_NPROC: stub("nproc", nproc),
			WFC_MEMINFO: meminfoPath,
			WFC_FS_ROOT: fsRoot,
			WFC_POWERSHELL: powershell,
		},
		encoding: "utf8",
	});
	expect(r.status).toBe(0);
	expect(r.stderr).toBe("");
	return r.stdout;
};

describe("the machine-figures line", () => {
	it("gives architecture, cores, MemTotal and SwapTotal in MiB, in one line", () => {
		expect(figures()).toBe(
			"Machine (read live): aarch64; 8 cores; MemTotal 10240 MiB; SwapTotal 2048 MiB; Node v24.18.0.\n",
		);
	});

	it("prints whichever figures it reads, not fixed ones", () => {
		expect(
			figures({
				uname: "x86_64",
				nproc: "16",
				meminfo: "MemTotal: 65536000 kB\nSwapTotal: 0 kB\n",
			}),
		).toBe(
			"Machine (read live): x86_64; 16 cores; MemTotal 64000 MiB; SwapTotal 0 MiB; Node v24.18.0.\n",
		);
	});
});

describe.runIf(fs.existsSync("/proc/meminfo"))(
	"the real binaries and meminfo",
	() => {
		it("give the line this machine's own figures", () => {
			const real = (cmd: string) =>
				spawnSync("bash", ["-c", cmd], { encoding: "utf8" }).stdout.trim();
			const meminfo = fs.readFileSync("/proc/meminfo", "utf8");
			const kb = (line: RegExp) => Number(meminfo.match(line)?.[1]);
			const env = { ...process.env };
			delete env.WFC_UNAME;
			delete env.WFC_NPROC;
			delete env.WFC_MEMINFO;
			delete env.WFC_NODE;
			env.WFC_FS_ROOT = dir;
			const r = spawnSync("bash", [HOOK], { env, encoding: "utf8" });
			expect(r.stdout).toBe(
				`Machine (read live): ${real("uname -m")}; ${real("nproc")} cores; ` +
					`MemTotal ${Math.floor(kb(/^MemTotal:\s+(\d+) kB$/m) / 1024)} MiB; ` +
					`SwapTotal ${Math.floor(kb(/^SwapTotal:\s+(\d+) kB$/m) / 1024)} MiB; ` +
					`Node ${real("node --version")}.\n`,
			);
		});
	},
);

describe("a read that fails is named, never zeroed", () => {
	it.each<[string, Stubs, string]>([
		[
			"no meminfo",
			{ meminfo: null },
			"Machine (read live): aarch64; 8 cores; Node v24.18.0; unreadable: MemTotal, SwapTotal.\n",
		],
		[
			"a meminfo with no SwapTotal",
			{ meminfo: "MemTotal: 2048 kB\n" },
			"Machine (read live): aarch64; 8 cores; MemTotal 2 MiB; Node v24.18.0; unreadable: SwapTotal.\n",
		],
		[
			"a garbled MemTotal",
			{ meminfo: "MemTotal: lots kB\nSwapTotal: 1024 kB\n" },
			"Machine (read live): aarch64; 8 cores; SwapTotal 1 MiB; Node v24.18.0; unreadable: MemTotal.\n",
		],
		[
			"a failing uname",
			{ uname: null },
			"Machine (read live): 8 cores; MemTotal 10240 MiB; SwapTotal 2048 MiB; Node v24.18.0; unreadable: architecture.\n",
		],
		[
			"a failing nproc",
			{ nproc: null },
			"Machine (read live): aarch64; MemTotal 10240 MiB; SwapTotal 2048 MiB; Node v24.18.0; unreadable: cores.\n",
		],
		[
			"every read failing",
			{ uname: null, nproc: null, meminfo: null },
			"Machine (read live): Node v24.18.0; unreadable: architecture, cores, MemTotal, SwapTotal.\n",
		],
	])("%s", (_, stubs, line) => {
		const out = figures(stubs);
		expect(out).toBe(line);
		expect(out).not.toMatch(/\b0 (?:cores|MiB)/);
	});
});

describe("the Node version, against the plugin's floor in package.json", () => {
	const figuresSeen =
		"aarch64; 8 cores; MemTotal 10240 MiB; SwapTotal 2048 MiB";
	const floor = JSON.parse(
		fs.readFileSync(path.resolve(__dirname, "..", "package.json"), "utf8"),
	).engines.node.replace(">=", "");

	it.each([
		["at the floor", `v${floor}`],
		["above it", "v25.0.0"],
	])("names a version %s, and nothing more", (_, node) => {
		expect(figures({ node })).toBe(
			`Machine (read live): ${figuresSeen}; Node ${node}.\n`,
		);
	});

	it("names a version below it, and says the .mts programs will not run", () => {
		expect(figures({ node: "v24.11.9" })).toBe(
			`Machine (read live): ${figuresSeen}; Node v24.11.9.\n` +
				`NODE-BELOW-FLOOR — Node v24.11.9 is below the plugin's floor v${floor}: its .mts programs will not run. Install Node ${floor.replace(/\.\d+$/, "")} or later.\n`,
		);
	});

	it.each([
		["no node", null],
		["a garbled version", "node 24"],
	])("names Node unreadable on %s", (_, node) => {
		expect(figures({ node })).toBe(
			`Machine (read live): ${figuresSeen}; unreadable: Node.\n`,
		);
	});

	it("reads the floor from engines.json in a shipped plugin, which has no package.json", () => {
		const plugin = path.join(dir, "plugin");
		fs.mkdirSync(path.join(plugin, "scripts"), { recursive: true });
		fs.copyFileSync(HOOK, path.join(plugin, "scripts", "machine-figures.sh"));
		fs.writeFileSync(
			path.join(plugin, "engines.json"),
			JSON.stringify({ engines: { node: ">=30.1.0" } }, null, "\t"),
		);

		expect(
			figures({
				node: "v30.0.5",
				hook: path.join(plugin, "scripts", "machine-figures.sh"),
			}),
		).toContain(
			"NODE-BELOW-FLOOR — Node v30.0.5 is below the plugin's floor v30.1.0: its .mts programs will not run. Install Node 30.1 or later.",
		);
	});
});

describe("the computer-use line", () => {
	const Interop = "proc/sys/fs/binfmt_misc/WSLInterop";
	const Powershell =
		"mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe";
	const plant = (root: string, rel: string) => {
		fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
		fs.writeFileSync(path.join(root, rel), "");
	};
	const Line = /^Computer use here is the desktop helper \(/m;
	const lineOf = (out: string) =>
		out.split("\n").find((l) => Line.test(l)) ?? "";

	it("names the desktop helper and the child by absolute path where WSL interop and the host's powershell.exe both exist, in about 150 bytes besides them", () => {
		const root = path.join(dir, "root");
		plant(root, Interop);
		plant(root, Powershell);
		const line = lineOf(figures({ fsRoot: root }));
		const helper = path.join(path.dirname(HOOK), "desktop-helper.mts");
		const child = path.join(path.dirname(HOOK), "claude-child.js");
		expect(line).toBe(
			`Computer use here is the desktop helper (${helper}), run through \`node ${child} desktop\`; a missing mcp__computer-use__* tool is not missing it.`,
		);
		expect(
			Buffer.byteLength(line.replace(helper, "").replace(child, "")),
		).toBeLessThanOrEqual(170);
	});

	it("names the paths beside the script in an adopter's copy of the plugin, run by absolute path from elsewhere", () => {
		const root = path.join(dir, "root");
		plant(root, Interop);
		plant(root, Powershell);
		const scripts = path.join(dir, "adopter", ".claude", "plugin", "scripts");
		fs.mkdirSync(scripts, { recursive: true });
		const hook = path.join(scripts, "machine-figures.sh");
		fs.copyFileSync(HOOK, hook);
		const line = lineOf(figures({ fsRoot: root, hook }));
		expect(line).toContain(`(${path.join(scripts, "desktop-helper.mts")})`);
		expect(line).toContain(
			`\`node ${path.join(scripts, "claude-child.js")} desktop\``,
		);
	});

	it("probes the powershell.exe WFC_POWERSHELL names", () => {
		const root = path.join(dir, "root");
		plant(root, Interop);
		const powershell = path.join(dir, "elsewhere", "powershell.exe");
		plant(dir, path.join("elsewhere", "powershell.exe"));
		expect(figures({ fsRoot: root, powershell })).toMatch(Line);
		expect(
			figures({ fsRoot: root, powershell: path.join(dir, "absent.exe") }),
		).not.toMatch(Line);
	});

	it.each([
		["WSL interop", Powershell],
		["the host's powershell.exe", Interop],
	])("stays silent without %s", (_, only) => {
		const root = path.join(dir, "root");
		plant(root, only);
		expect(figures({ fsRoot: root })).not.toMatch(Line);
	});
});
