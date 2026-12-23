import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { at } from "./home.mjs";

export const WORK = "/trial/work";
export const TOOLS = ["Bash", "Edit", "Read", "Write"];
// EndConversation cannot be removed by --tools (https://code.claude.com/docs/en/cli-reference)
export const TOOLS_ALLOWED_AT_START = [...TOOLS, "EndConversation"];

export const MANAGED_SETTINGS = {
	permissions: {
		defaultMode: "dontAsk",
		disableBypassPermissionsMode: "disable",
		allow: ["Bash", "Read", `Edit(/${WORK}/**)`, "Edit(//tmp/**)"],
		deny: [
			"WebFetch",
			"WebSearch",
			"Agent",
			"Skill",
			"mcp__*",
			"Read(//proc/**)",
		],
	},
	allowManagedPermissionRulesOnly: true,
	disableAllHooks: true,
	sandbox: {
		enabled: true,
		failIfUnavailable: true,
		allowUnsandboxedCommands: false,
		autoAllowBashIfSandboxed: true,
		excludedCommands: [],
		socatPath: "/trial/socat/run",
		network: {
			allowedDomains: [],
			strictAllowlist: true,
			allowManagedDomainsOnly: true,
		},
		credentials: {
			envVars: [{ name: "CLAUDE_CODE_OAUTH_TOKEN", mode: "deny" }],
		},
	},
};

const SOCAT_RUN = `#!/bin/sh
LD_LIBRARY_PATH=/trial/socat/usr/lib/${os.arch() === "arm64" ? "aarch64" : "x86_64"}-linux-gnu exec /trial/socat/usr/bin/socat "$@"
`;

export function pinnedClaude() {
	const vendor = at("vendor");
	const pinned = fs.readdirSync(vendor).find((f) => /^claude-\d/.test(f));
	if (pinned) return path.join(vendor, pinned);
	const live = fs.realpathSync(path.join(os.homedir(), ".local/bin/claude"));
	const to = path.join(vendor, `claude-${path.basename(live)}`);
	const part = path.join(vendor, "part");
	fs.copyFileSync(live, part);
	fs.chmodSync(part, 0o555);
	fs.renameSync(part, to);
	return to;
}

function toolchain() {
	const node = path.resolve(path.dirname(process.execPath), "..");
	const conda = path.join(os.homedir(), "miniforge3");
	return { node, conda: fs.existsSync(conda) ? conda : null };
}

function etcBinds() {
	return fs
		.readdirSync("/etc")
		.filter((name) => name !== "claude-code" && fs.existsSync(`/etc/${name}`))
		.flatMap((name) => ["--ro-bind", `/etc/${name}`, `/etc/${name}`]);
}

/**
 * @param {{dir: string, mounts?: {from: string, to: string}[], claude?: string,
 *   settings?: object, socat?: boolean}} run
 */
export function wallArgs({
	dir,
	mounts = [],
	claude = pinnedClaude(),
	settings = MANAGED_SETTINGS,
	socat = true,
}) {
	const managed = path.join(dir, "managed");
	fs.mkdirSync(managed, { recursive: true });
	fs.mkdirSync(path.join(dir, "config"), { recursive: true });
	fs.writeFileSync(
		path.join(managed, "managed-settings.json"),
		JSON.stringify(settings, null, 2),
	);
	const socatDir = at("vendor", "socat");
	if (socat && !fs.existsSync(path.join(socatDir, "run")))
		fs.writeFileSync(path.join(socatDir, "run"), SOCAT_RUN, { mode: 0o755 });
	const { node, conda } = toolchain();
	return [
		"--die-with-parent",
		"--new-session",
		"--unshare-user",
		"--unshare-pid",
		"--unshare-ipc",
		"--unshare-uts",
		"--hostname",
		"trial",
		"--unsetenv",
		"DBUS_SESSION_BUS_ADDRESS",
		"--unsetenv",
		"XDG_RUNTIME_DIR",
		"--ro-bind",
		"/usr",
		"/usr",
		"--symlink",
		"usr/bin",
		"/bin",
		"--symlink",
		"usr/sbin",
		"/sbin",
		"--symlink",
		"usr/lib",
		"/lib",
		"--dir",
		"/etc",
		...etcBinds(),
		"--ro-bind",
		managed,
		"/etc/claude-code",
		"--proc",
		"/proc",
		"--dev",
		"/dev",
		"--tmpfs",
		"/tmp",
		"--dir",
		"/run",
		"--dir",
		"/var/tmp",
		"--ro-bind",
		node,
		node,
		...(conda ? ["--ro-bind", conda, conda] : []),
		"--ro-bind",
		claude,
		"/trial/bin/claude",
		...(socat ? ["--ro-bind", socatDir, "/trial/socat"] : []),
		"--dir",
		"/trial/home",
		"--bind",
		path.join(dir, "config"),
		"/trial/config",
		"--bind",
		path.join(dir, "work"),
		WORK,
		...mounts.flatMap((m) => ["--ro-bind", m.from, m.to]),
		"--remount-ro",
		"/",
		"--chdir",
		WORK,
	];
}

/** @param {{token?: string, env?: Record<string, string>}} opts */
function wallEnv({ token, env = {} }) {
	const { node, conda } = toolchain();
	const bins = [
		"/trial/bin",
		path.join(node, "bin"),
		...(conda ? [path.join(conda, "bin")] : []),
		"/usr/local/bin",
		"/usr/bin",
		"/bin",
	];
	return {
		// `systemd-run --user` needs these two
		XDG_RUNTIME_DIR:
			process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.()}`,
		DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS ?? "",
		PATH: bins.join(":"),
		HOME: "/trial/home",
		USER: "trial",
		LANG: "C.UTF-8",
		TERM: "dumb",
		CLAUDE_CONFIG_DIR: "/trial/config",
		CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS: "1",
		CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
		CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
		CLAUDE_CODE_DISABLE_CRON: "1",
		CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
		CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
		ENABLE_CLAUDEAI_MCP_SERVERS: "false",
		DISABLE_UPDATES: "1",
		...env,
		...(token ? { CLAUDE_CODE_OAUTH_TOKEN: token } : {}),
	};
}

const UID = process.getuid?.();
export const cgroupOf = (scope) =>
	`/sys/fs/cgroup/user.slice/user-${UID}.slice/user@${UID}.service/app.slice/${scope}`;

function readCgroup(scope, file, keys) {
	let text = "";
	try {
		text = fs.readFileSync(`${cgroupOf(scope)}/${file}`, "utf8");
	} catch {
		return 0;
	}
	return keys.reduce(
		(sum, key) =>
			sum + Number(text.match(new RegExp(`^${key} (\\d+)`, "m"))?.[1] ?? 0),
		0,
	);
}

export const heldBytes = (scope) =>
	readCgroup(scope, "memory.stat", ["anon", "shmem"]);

/**
 * @param {Parameters<typeof wallArgs>[0] & {name: string, memoryMb: number,
 *   token?: string, env?: Record<string, string>, timeoutMs: number,
 *   input?: string, onLine?: (line: string, stop: () => void) => void,
 *   started?: (scope: string) => void}} run
 * @param {string[]} command
 */
export async function runInWall(run, command) {
	const scope = `trial-${run.name}-${Date.now()}.scope`;
	const child = spawn(
		"systemd-run",
		[
			"--user",
			"--scope",
			"--quiet",
			"--collect",
			`--unit=${scope}`,
			"-p",
			`MemoryMax=${run.memoryMb}M`,
			"-p",
			"MemorySwapMax=0",
			"-p",
			"OOMPolicy=continue",
			"-p",
			"TasksMax=512",
			"/usr/bin/bwrap",
			...wallArgs(run),
			"--",
			...command,
		],
		{ env: wallEnv(run), stdio: ["pipe", "pipe", "pipe"] },
	);
	run.started?.(scope);
	let heldMb = 0;
	let oomKills = 0;
	const sampler = setInterval(() => {
		heldMb = Math.max(heldMb, Math.round(heldBytes(scope) / 1e6));
		oomKills = Math.max(
			oomKills,
			readCgroup(scope, "memory.events", ["oom_kill"]),
		);
	}, 1000);
	child.stdin.on("error", () => undefined);
	child.stdin.end(run.input ?? "");
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		stop();
	}, run.timeoutMs);
	const stop = () => {
		spawn("systemctl", ["--user", "kill", "--signal=KILL", scope], {
			stdio: "ignore",
		});
	};
	let stdout = "";
	let stderr = "";
	let pending = "";
	child.stdout.setEncoding("utf8").on("data", (d) => {
		if (!run.onLine) {
			stdout += d;
			return;
		}
		const lines = (pending + d).split("\n");
		pending = lines.pop() ?? "";
		for (const line of lines) if (line) run.onLine(line, stop);
	});
	child.stderr.setEncoding("utf8").on("data", (d) => {
		stderr = (stderr + d).slice(-20_000);
	});
	const [status, signal] = await new Promise((resolve, reject) => {
		child.on("error", reject);
		child.on("close", (...end) => resolve(end));
	});
	clearTimeout(timer);
	clearInterval(sampler);
	if (pending) run.onLine?.(pending, stop);
	return { status, signal, stdout, stderr, timedOut, heldMb, oomKills };
}
