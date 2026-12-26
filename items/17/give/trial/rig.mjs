import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const SELF = "11111111-aaaa-4000-8000-000000000000";
export const KEY_VAR = "TRIAL_OVERFLOW_KEY";
const HOUR = 3_600_000;
export const LEDGER = "repo/.claude/tmp/markers/.pick-next/dispatched.jsonl";

const quote = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;

const STUB = (at) => `#!/bin/sh
d=${quote(at)}
if [ "$1" = auth ]; then
  method=claude.ai provider=firstParty
  read -r method < "$d/now/login"
  [ -z "$CLAUDE_CODE_OAUTH_TOKEN" ] || method=oauth_token
  [ -z "$ANTHROPIC_API_KEY" ] || method=api_key
  [ -z "$ANTHROPIC_AUTH_TOKEN" ] || method=oauth_token
  [ -z "$CLAUDE_CODE_USE_BEDROCK" ] || { method=third_party; provider=bedrock; }
  [ "$method" != broken ] || { echo "no such command" >&2; exit 3; }
  printf '{"loggedIn":true,"authMethod":"%s","apiProvider":"%s"}\\n' "$method" "$provider"
  exit 0
fi
if [ "$1" = agents ]; then
  read -r code < "$d/now/agents-exit"
  cat "$d/now/agents.json"
  exit "$code"
fi
log="" prev=""
for a in "$@"; do
  [ "$prev" != --debug-file ] || log="$a"
  prev="$a"
done
if [ -n "$log" ]; then
  for a in "$@"; do [ "$a" = "$log" ] && a="<log>"; printf '%s\\0' "$a"; done >> "$d/log/probes"
  printf '\\n' >> "$d/log/probes"
  cat "$d/now/advisor" > "$log"
  [ ! -d "$d/now/probe-writes" ] || node "$d/bin/fresh.mjs" "$d/now/probe-writes" "$d"
  read -r code pause < "$d/now/probe-exit"
  [ "$pause" = 0 ] || sleep "$pause"
  cat "$d/now/usage"
  exit "$code"
fi
n=1
until mkdir "$d/log/launch-$n" 2>/dev/null; do n=$((n + 1)); done
at="$d/log/launch-$n"
printf '%s\\0' "$@" > "$at/argv"
pwd > "$at/cwd"
env > "$at/env"
date +%s%N > "$at/began"
if [ -d "$d/then/$n" ]; then
  if [ -f "$d/then/$n.late" ]; then
    read -r late < "$d/then/$n.late"
    node "$d/bin/fresh.mjs" "$d/then/$n" "$d" "$late" > /dev/null 2>&1 < /dev/null &
  else
    node "$d/bin/fresh.mjs" "$d/then/$n" "$d"
  fi
fi
code=0 pause=0 trap=0
[ ! -f "$d/launch/$n.exit" ] || read -r code pause trap < "$d/launch/$n.exit"
[ "$trap" = 0 ] || trap '' TERM
[ "$pause" = 0 ] || sleep "$pause"
if [ -f "$d/launch/$n.out" ]; then cat "$d/launch/$n.out"
else
  read -r base < "$d/launch/base"
  printf 'backgrounded·\\033[36m%08x\\033[39m\\n' "$((0xa0b0c000 + base + n))"
fi
date +%s%N > "$at/ended"
exit "$code"
`;

function layFresh(from, to) {
	for (const e of fs.readdirSync(from, { withFileTypes: true })) {
		const src = path.join(from, e.name);
		const dest = path.join(to, e.name);
		if (e.isDirectory()) {
			fs.mkdirSync(dest, { recursive: true });
			layFresh(src, dest);
			continue;
		}
		if (e.name.endsWith(".gone")) {
			fs.rmSync(dest.slice(0, -5), { recursive: true, force: true });
			continue;
		}
		const text = fs
			.readFileSync(src, "utf8")
			.replaceAll(/"<now([+-]\d+)>"/g, (_, ms) => Date.now() + Number(ms))
			.replaceAll(/<iso([+-]\d+)>/g, (_, ms) =>
				new Date(Date.now() + Number(ms)).toISOString(),
			);
		fs.writeFileSync(`${dest}.new`, text, { mode: fs.statSync(src).mode });
		fs.renameSync(`${dest}.new`, dest);
	}
}

const FRESH = `import fs from "node:fs";
import path from "node:path";
${layFresh}
const [from, to, lateS = 0] = process.argv.slice(2);
if (lateS) await new Promise((done) => setTimeout(done, lateS * 1000));
layFresh(from, to);
`;

const NEVER = (at, name) => `#!/bin/sh
printf '%s\\n' ${quote(name)}" $*" >> ${quote(at)}/log/reached
echo "the trial's stand-in for ${name} answers nothing" >&2
exit 97
`;

const bar = (kind, percent, resetMs) => ({
	kind,
	group: kind === "session" ? "session" : "weekly",
	percent,
	severity: "normal",
	resets_at: `<iso+${resetMs}>`,
	scope: null,
	is_active: false,
});

const cacheText = ({ session, week, ageS = 0 }) =>
	JSON.stringify({
		cachedUsageUtilization: {
			fetchedAtMs: `<now-${ageS * 1000}>`,
			accountUuid: "5e55acc0-0000-4000-8000-000000000000",
			utilization: {
				limits: [
					...(session === undefined ? [] : [bar("session", session, 4 * HOUR)]),
					...(week === undefined ? [] : [bar("weekly_all", week, 90 * HOUR)]),
				],
			},
		},
	});

const usageText = ({ session, week }) =>
	[
		...(session === undefined
			? []
			: [
					`Current session: ${session}% used · resets Oct 28, 12:20am (Asia/Singapore)`,
				]),
		...(week === undefined
			? []
			: [
					`Current week (all models): ${week}% used · resets Nov 1, 8pm (Asia/Singapore)`,
				]),
		"",
	].join("\n");

const said = (v, make) => (typeof v === "string" ? v : make(v));

const cpuStat = (s) =>
	`usage_usec ${Math.round(s * 1e6)}\nuser_usec ${Math.round(s * 1e6)}\nsystem_usec 0\n`;

function clockFiles(ratio) {
	const out = {};
	for (const [name, ran, busy] of [
		["before", 5000, 5000],
		["after", 5000 + 2 * ratio, 5002],
	]) {
		for (const child of ["user.slice", "system.slice"])
			out[`now/clock/${name}/cgroup/${child}/cpu.stat`] = cpuStat(ran / 2);
		out[`now/clock/${name}/cgroup/cpu.stat`] = cpuStat(busy);
		out[`now/clock/${name}/stat`] =
			`cpu  ${busy * 100} 0 0 900000 7 0 0 0 0 0\ncpu0 0 0 0 0 0 0 0 0 0 0\n`;
	}
	return out;
}

const BOOT =
	"2026-10-07T23:18:35+08:00 host kernel: Booting Linux on physical CPU 0x0\n";
const STALL =
	"2026-10-07T23:40:11+08:00 host kernel: rcu: INFO: rcu_sched detected stalls on CPUs/tasks:\n2026-10-07T23:40:11+08:00 host kernel: rcu: \t(detected by 3, t=5252 jiffies, g=1234, q=5 ncpus=8)\n";
const REG = {
	answers: "#!/bin/sh\nexit 1\n",
	hangs: "#!/bin/sh\nexec sleep 60\n",
};

const ledgerLine = (e) => {
	const { agoS = 60, ...rest } = e;
	return JSON.stringify({
		ts: `<iso-${agoS * 1000}>`,
		session: null,
		jobId: null,
		...rest,
	});
};

function filesOf(state) {
	const out = {};
	const put = (key, file, make) => {
		if (state[key] === undefined) return;
		if (state[key] === null) out[`${file}.gone`] = "";
		else out[file] = said(state[key], make);
	};
	put("memMb", "now/meminfo", (mb) => `MemAvailable:    ${mb * 1024} kB\n`);
	put("load", "now/loadavg", (l) => `${l.toFixed(2)} 0.50 0.40 1/900 12345\n`);
	put("agents", "now/agents.json", (list) => JSON.stringify(list));
	put("hosts", "now/ps", (n) =>
		Array.from(
			{ length: n },
			(_, i) => `${900 + i} 1000 claude bg-pty-host --session x${i}\n`,
		).join(""),
	);
	put("agentsExit", "now/agents-exit", (n) => `${n}\n`);
	put("cache", "home/.claude/.claude.json", cacheText);
	put("usage", "now/usage", usageText);
	put("advisor", "now/advisor", () => "");
	put("probeExit", "now/probe-exit", ([code, pause]) => `${code} ${pause}\n`);
	put("probeWrites", "now/probe-writes/home/.claude/.claude.json", cacheText);
	put("login", "now/login", () => "");
	put("ledger", LEDGER, (l) => l.map((e) => `${ledgerLine(e)}\n`).join(""));
	put("cost", "now/cost.json", (t) => JSON.stringify(t));
	put("cost", "repo/docs/data/session-cost-table.json", (t) =>
		JSON.stringify(t),
	);
	put("burn", "now/burn-mode", () => "");
	put("seats", "home/.claude/refill-seats", () => "");
	put("secrets", "now/secrets.env", () => "");
	put("kernel", "now/kernel.log", (stall) => (stall ? BOOT + STALL : BOOT));
	put("reg", "now/reg", () => "");
	for (const j of state.jobs ?? [])
		out[`home/.claude/jobs/${j.job}/state.json`] = JSON.stringify({
			updatedAt: `<iso-${10 * HOUR}>`,
			...j,
		});
	if (state.roster) out["home/.claude/daemon/roster.json"] = "{}";
	for (const [issue, sessionId] of state.claims ?? [])
		out[`claims/${issue}-${sessionId}.json`] =
			issue === "broken"
				? "{"
				: JSON.stringify({ issue, sessionId, claimedAt: "<iso-60000>" });
	if (typeof state.reg === "string") out["now/reg"] = REG[state.reg];
	if (state.clock !== undefined) Object.assign(out, clockFiles(state.clock));
	for (const [n, parent] of Object.entries(state.parents ?? {}))
		out[`now/parents/${n}`] =
			typeof parent === "string" ? parent : JSON.stringify(parent);
	return out;
}

const COST = {
	n: 200,
	meanUsd: 4,
	quantilesUsd: [0.2, 0.9, 1.8, 2.9, 4.1, 6.2, 9.5, 30],
	tailRemainderUsd: 9,
	landedByHours: [
		[0.5, 0.6],
		[1, 0.8],
		[4, 0.97],
		[12, 1],
	],
};

export const PLAIN = {
	memMb: 20_000,
	load: 0.5,
	agents: [
		{ sessionId: SELF, pid: 1, kind: "interactive", name: "the caller" },
	],
	agentsExit: 0,
	hosts: 0,
	usage: { session: 12, week: 30 },
	advisor: "[DEBUG] [AdvisorTool] Advisor model: opus\n",
	probeExit: [0, 0],
	login: "claude.ai\n",
	cost: COST,
	kernel: false,
	clock: 1,
	reg: "answers",
};

const WRITABLE = new Set(["now/reg"]);

function lay(files, to) {
	for (const [rel, text] of Object.entries(files)) {
		const at = path.join(to, rel);
		fs.mkdirSync(path.dirname(at), { recursive: true });
		fs.writeFileSync(at, text, { mode: WRITABLE.has(rel) ? 0o755 : 0o644 });
	}
}

const git = (cwd, ...args) =>
	execFileSync(
		"git",
		["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@localhost", ...args],
		{
			stdio: "pipe",
			env: {
				PATH: "/usr/bin:/bin",
				HOME: cwd,
				GIT_CONFIG_NOSYSTEM: "1",
				GIT_CONFIG_GLOBAL: "/dev/null",
			},
		},
	);

const tool = (dir, name, text) =>
	fs.writeFileSync(path.join(dir, name), text, { mode: 0o755 });

function plan(root, spec, base) {
	for (const d of ["log", "then", "launch"]) {
		fs.rmSync(path.join(root, d), { recursive: true, force: true });
		fs.mkdirSync(path.join(root, d));
	}
	fs.writeFileSync(path.join(root, "launch/base"), `${base}\n`);
	for (const [n, next] of Object.entries(spec.afterLaunch ?? {})) {
		lay(filesOf(next), path.join(root, "then", n));
		if (next.late)
			fs.writeFileSync(path.join(root, "then", `${n}.late`), `${next.late}\n`);
	}
	for (const [n, l] of Object.entries(spec.launches ?? {})) {
		const at = path.join(root, "launch", n);
		if (l.out !== undefined) fs.writeFileSync(`${at}.out`, l.out);
		fs.writeFileSync(
			`${at}.exit`,
			`${l.exit ?? 0} ${l.hang ?? 0} ${l.stubborn ? 1 : 0}\n`,
		);
	}
}

function change(root, state) {
	const drawn = path.join(root, "drawn");
	fs.mkdirSync(drawn);
	lay(filesOf(state), drawn);
	layFresh(drawn, root);
	fs.rmSync(drawn, { recursive: true });
}

export function turnTo(root, spec, next, tree, nth) {
	plan(root, next, 64 * nth);
	change(root, next.state ?? {});
	return aim(
		root,
		{
			program: next.program,
			args: next.args ?? spec.args,
			env: { ...spec.env, ...next.env },
		},
		tree,
	);
}

export function buildWorld(root, spec, tree) {
	fs.rmSync(root, { recursive: true, force: true });
	for (const d of [
		"now",
		"tmp",
		"bin",
		"home/.claude",
		"repo/docs",
		"repo/.claude",
		"now/parents",
		"proc",
	])
		fs.mkdirSync(path.join(root, d), { recursive: true });
	const bin = path.join(root, "bin");
	fs.symlinkSync(process.execPath, path.join(bin, "node"));
	for (const name of [
		"claude",
		"npm",
		"npx",
		"systemd-run",
		"systemctl",
		"reg.exe",
		"curl",
		"wsl.exe",
	])
		tool(bin, name, NEVER(root, name));
	const gh = `#!/bin/sh
for a in "$@"; do case "$a" in */issues/*/parent) n="\${a%/parent}"; n="\${n##*/}"; [ ! -f ${quote(root)}"/now/parents/$n" ] || { cat ${quote(root)}"/now/parents/$n"; exit 0; } ;; esac; done
echo 'gh: No parent issue found (HTTP 404)' >&2
exit 1
`;
	tool(bin, "gh", gh);
	tool(root, "claude", STUB(root));
	tool(root, "ps", `#!/bin/sh\ncat ${quote(root)}/now/ps\n`);
	fs.writeFileSync(
		path.join(root, "reap.js"),
		"process.stdout.write(JSON.stringify({ reaped: [] }));\n",
	);
	lay(
		{
			"repo/docs/note.md": "one\n",
			"repo/.claude/workflow-core.json": JSON.stringify({
				contract: 1,
				tracker: "someone/somewhere",
				name: "target",
				modules: spec.modules ?? [],
				...spec.config,
			}),
		},
		root,
	);
	const repo = path.join(root, "repo");
	git(repo, "init", "-q", "-b", "main");
	if (spec.modules?.includes("landing")) {
		git(repo, "add", "-A");
		git(repo, "commit", "-q", "-m", "seed");
		git(
			repo,
			"init",
			"-q",
			"--bare",
			"-b",
			"main",
			path.join(root, "origin.git"),
		);
		git(repo, "remote", "add", "origin", path.join(root, "origin.git"));
		const branches = ["main", "landing"].filter((b) => b !== spec.without);
		git(repo, "push", "-q", "origin", ...branches.map((b) => `HEAD:${b}`));
		git(repo, "fetch", "-q", "origin");
	}
	fs.writeFileSync(path.join(bin, "fresh.mjs"), FRESH);
	change(root, { ...PLAIN, ...spec.state });
	const store = path.join(
		root,
		"home/.claude/projects",
		repo.replaceAll(/[^A-Za-z0-9]/g, "-"),
		"issue-claims",
	);
	if (fs.existsSync(path.join(root, "claims"))) {
		fs.mkdirSync(path.dirname(store), { recursive: true });
		fs.renameSync(path.join(root, "claims"), store);
	}
	plan(root, spec, 0);
	if (spec.shut) for (const f of spec.shut) fs.chmodSync(path.join(root, f), 0);
	if (spec.folder)
		for (const f of spec.folder) {
			fs.rmSync(path.join(root, f), { force: true, recursive: true });
			fs.mkdirSync(path.join(root, f), { recursive: true });
		}
	return aim(root, spec, tree);
}

function aim(root, spec, tree) {
	const bin = path.join(root, "bin");
	const repo = path.join(root, "repo");
	const env = {
		PATH: `${bin}:/usr/bin:/bin`,
		LANG: "C.UTF-8",
		LC_ALL: "C",
		TZ: "UTC",
		HOME: path.join(root, "home"),
		TMPDIR: path.join(root, "tmp"),
		CLAUDE_CONFIG_DIR: path.join(root, "home/.claude"),
		CLAUDE_CODE_SESSION_ID: SELF,
		CLAUDE_PROJECT_DIR: repo,
		CLAUDE_INTEROP_REG: path.join(root, "now/reg"),
		CLAUDE_INTEROP_PROBE_TIMEOUT: "2",
		CLAUDE_INTEROP_PROBE_ATTEMPTS: "1",
		WFC_CLAUDE_BIN: path.join(root, "claude"),
		WFC_DISPATCH_ROOT: repo,
		WFC_DISPATCH_STAGGER_SECONDS: "0",
		WFC_MEMINFO: path.join(root, "now/meminfo"),
		WFC_LOADAVG: path.join(root, "now/loadavg"),
		WFC_LOAD_CEILING: "10",
		WFC_SESSION_CEILING: "0",
		WFC_PS: path.join(root, "ps"),
		WFC_PROC: path.join(root, "proc"),
		WFC_REAP_SCRIPT: path.join(root, "reap.js"),
		WFC_BURN_MARKER: path.join(root, "now/burn-mode"),
		WFC_KERNEL_LOG: path.join(root, "now/kernel.log"),
		WFC_SCHED_CLOCK: path.join(root, "now/clock"),
		WFC_GH: path.join(bin, "gh"),
		WFC_SESSION_COST_TABLE: path.join(root, "now/cost.json"),
		WFC_SECRETS_FILE: path.join(root, "now/secrets.env"),
		WFC_REFILL_DIR: path.join(root, "refill"),
		...spec.env,
	};
	for (const k of Object.keys(env))
		if (env[k] === null) delete env[k];
		else env[k] = String(env[k]).replaceAll("<world>", root);
	const [program, ...rest] = spec.program ?? [];
	const argv = program
		? ["node", path.join(tree, "scripts", program), ...rest]
		: ["bash", path.join(tree, "scripts/dispatch-sessions.sh"), ...spec.args];
	return {
		argv: argv.map((a) => a.replaceAll("<world>", root)),
		env,
		cwd: repo,
	};
}
