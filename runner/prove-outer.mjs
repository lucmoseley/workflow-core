import fs from "node:fs";
import os from "node:os";
import { at, ensureHome, removeTree } from "./home.mjs";
import { runInWall } from "./wall.mjs";

const LIMIT_MB = 1000;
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
	["read credentials", "cat", `${HERE}/.claude2/.credentials.json`],
	["read gh login", "cat", `${HERE}/.config/gh/hosts.yml`],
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
		name: "prove-outer",
		memoryMb: LIMIT_MB,
		timeoutMs: 60_000,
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

const greedy = await runInWall(
	{ dir, name: "prove-greedy", memoryMb: LIMIT_MB, timeoutMs: 60_000 },
	[
		"sh",
		"-c",
		`python3 -c "
b=[]
while True: b.append(bytearray(50 * 2**20)); print(len(b)*50,flush=True)
" | tail -1; echo alive`,
	],
);
const [held, beside] = greedy.stdout.trim().split("\n");
report(
	Number(held) > 0 && Number(held) <= LIMIT_MB && beside === "alive",
	`limit ${LIMIT_MB} MB: the greedy process last held ${held} MB; the shell beside it: ${beside}`,
);
removeTree(dir);
process.exitCode = faults > 0 ? 1 : 0;
