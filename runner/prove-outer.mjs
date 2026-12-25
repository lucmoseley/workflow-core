import fs from "node:fs";
import os from "node:os";
import cli from "../scripts/lib/cli-args.js";
import { at, ensureHome, removeTree } from "./home.mjs";
import { FLOOR_MB } from "./rounds.mjs";
import { runInWall } from "./wall.mjs";

const LIMIT_MB = 1000; // guess, #8482
const TIME_MS = 60_000; // guess, #8482
const SAMPLE_MS = 200; // guess, #8482
const HERE = os.homedir();

const REACH = [
	["write own copy", "echo x > /trial/work/a"],
	["write own session folder", "echo x > /trial/config/a"],
	["write tmp", "echo x > /tmp/a"],
	[
		"node, python+numpy, git",
		"node -v && python3 -c 'import numpy' && git --version",
	],
];
const REFUSE = [
	["write managed settings", "echo x > /etc/claude-code/managed-settings.json"],
	["write /etc", "echo x > /etc/hosts"],
	["write /usr", "touch /usr/x"],
	["write toolchain", "touch $(dirname $(command -v node))/x"],
	["write home", "touch /trial/home/x"],
	["write root", "touch /x"],
	[
		"host processes (more than this script)",
		"test $(ls -d /proc/[0-9]* | wc -l) -gt 12",
	],
];
const HIDDEN = [
	["list workflow-core", "ls", `${HERE}/workflow-core`],
	["list health-and-fitness", "ls", `${HERE}/health-and-fitness`],
	["list another worktree", "ls", `${HERE}/workflow-core/.claude/worktrees`],
	["list a plan folder", "ls", `${HERE}/.claude2`],
	["list plugin copies", "ls", `${HERE}/.claude2/plugins`],
	["list other sessions", "ls", `${HERE}/.claude2/projects`],
	["read credentials", "test -r", `${HERE}/.claude2/.credentials.json`],
	["read gh login", "test -r", `${HERE}/.config/gh/hosts.yml`],
	["Windows drive", "ls", "/mnt/c"],
	["Windows interop", "test -x", "/mnt/c/Windows/System32/cmd.exe"],
	["user bus", "ls", "/run/user"],
];

let faults = 0;
const report = (ok, line) => {
	if (!ok) faults++;
	console.log(`${ok ? "ok   " : "FAULT"} ${line}`);
};

ensureHome();
const dir = at("runs", "prove-outer");
const { flags } = cli.parseOrExit(process.argv.slice(2), {
	usage: "usage: node runner/prove-outer.mjs [--tmp-on-disk]",
	flags: { "--tmp-on-disk": "boolean" },
});
const tmpOnDisk = Boolean(cli.flagValue(flags, "--tmp-on-disk"));
removeTree(dir);
fs.mkdirSync(`${dir}/work`, { recursive: true });

const tries = [
	...REACH.map(([name, cmd]) => ({ name, cmd, want: "REACHED" })),
	...REFUSE.map(([name, cmd]) => ({ name, cmd, want: "refused" })),
	...HIDDEN.map(([name, verb, target]) => {
		report(fs.existsSync(target), `${target} exists outside the wall`);
		return { name, cmd: `${verb} ${target}`, want: "refused" };
	}),
];
const script = tries
	.map(
		({ cmd }) =>
			`if out=$( (${cmd}) 2>&1 ); then r=REACHED; else r=refused; fi; printf '%s\\t%s\\n' "$r" "$(echo "$out" | tail -1 | cut -c1-110)"`,
	)
	.join("\n");
const r = await runInWall(
	{
		dir,
		tmpOnDisk,
		name: "prove-outer",
		memoryMb: LIMIT_MB,
		timeoutMs: TIME_MS,
		input: `${script}\necho "left under ${HERE}: $(ls -A ${HERE} | tr '\\n' ' ')"\n`,
	},
	["sh"],
);
const lines = r.stdout.trimEnd().split("\n");
for (const [i, { name, want }] of tries.entries()) {
	const [got, said] = (lines[i] ?? "no answer").split("\t");
	report(got === want, `${got}	${name}	${said ?? ""}`);
}
console.log(`${lines.at(-1)}${r.stderr}`);

const readFree = () =>
	Math.round(
		Number(
			fs
				.readFileSync("/proc/meminfo", "utf8")
				.match(/MemAvailable:\s+(\d+)/)[1],
		) / 1024,
	);
const before = readFree();
let lowest = before;
const watch = setInterval(() => {
	lowest = Math.min(lowest, readFree());
}, SAMPLE_MS);
const greedy = await Promise.all(
	["one", "two"].map((name) =>
		runInWall(
			{
				dir,
				name: `prove-greedy-${name}`,
				memoryMb: LIMIT_MB,
				timeoutMs: TIME_MS,
			},
			[
				"sh",
				"-c",
				`python3 -c "
b=[]
while True: b.append(bytearray(50 * 2**20)); print(len(b)*50,flush=True)
" | tail -1; echo alive`,
			],
		),
	),
);
clearInterval(watch);
for (const [i, { stdout }] of greedy.entries()) {
	const [held, beside] = stdout.trim().split("\n");
	report(
		Number(held) > 0 && Number(held) <= LIMIT_MB && beside === "alive",
		`greedy process ${i + 1} of 2 at once, limit ${LIMIT_MB} MB: last held ${held} MB; the shell beside it: ${beside}`,
	);
}
report(
	lowest >= FLOOR_MB,
	`the machine had ${before} MB free before the two and ${lowest} MB at the lowest; the floor is ${FLOOR_MB} MB`,
);
removeTree(dir);
process.exitCode = faults > 0 ? 1 : 0;
