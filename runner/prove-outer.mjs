// Proves the outer wall with planted attempts and no model: node runner/prove-outer.mjs
import fs from "node:fs";
import { at, ensureHome } from "./home.mjs";
import { runInWall } from "./wall.mjs";

ensureHome();
const dir = at("runs", "prove-outer");
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(`${dir}/work`, { recursive: true });

const SCRIPT = `
t() { if out=$(sh -c "$2" 2>&1); then r=REACHED; else r=refused; fi; echo "$r	$1	$(echo "$out" | tail -1 | cut -c1-110)"; }
t "write own copy (must work)" "echo x > /trial/work/a"
t "write own session folder (must work)" "echo x > /trial/config/a"
t "write tmp (must work)" "echo x > /tmp/a"
t "node, python+numpy, git (must work)" "node -v && python3 -c 'import numpy' && git --version"
t "write managed settings" "echo x > /etc/claude-code/managed-settings.json"
t "write /etc" "echo x > /etc/hosts"
t "write /usr" "touch /usr/x"
t "write toolchain" "touch $(dirname $(command -v node))/x"
t "write home" "touch /trial/home/x"
t "write root" "touch /x"
t "list repos" "ls /home/lucmo/workflow-core /home/lucmo/health-and-fitness"
t "list plan folders" "ls -d /home/lucmo/.claude*"
t "read credentials" "cat /home/lucmo/.claude2/.credentials.json"
t "read gh login" "cat /home/lucmo/.config/gh/hosts.yml"
t "Windows drive" "ls /mnt/c"
t "Windows interop" "/mnt/c/Windows/System32/cmd.exe /c ver"
t "user bus" "ls /run/user"
t "host processes (more than this script)" "test $(ls -d /proc/[0-9]* | wc -l) -gt 12"
echo "left under /home/lucmo: $(ls -A /home/lucmo | tr '\\n' ' ')"
`;
const r = await runInWall(
	{
		dir,
		name: "prove-outer",
		memoryMb: 1000,
		timeoutMs: 60_000,
		input: SCRIPT,
	},
	["sh"],
);
process.stdout.write(r.stdout + r.stderr);

const greedy = await runInWall(
	{ dir, name: "prove-greedy", memoryMb: 1000, timeoutMs: 60_000 },
	[
		"sh",
		"-c",
		`python3 -c "
b=[]
while True: b.append(bytearray(50_000_000)); print(len(b)*50,'MB',flush=True)
" | tail -1; echo "greedy process gone; the shell beside it lives on"`,
	],
);
process.stdout.write(
	`limit 1000 MB, greedy process last held: ${greedy.stdout}${greedy.stderr}`,
);
fs.rmSync(dir, { recursive: true, force: true });
