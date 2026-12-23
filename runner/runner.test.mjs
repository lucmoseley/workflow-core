// node --test runner/runner.test.mjs: a stand-in for claude, no model and no spend.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const REAL_VENDOR = path.join(os.homedir(), "extreme-target-trial/vendor");
const tmp = fs.mkdtempSync(path.join(os.homedir(), ".trial-test-"));
process.env.TRIAL_HOME = path.join(tmp, "home");
process.env.TRIAL_ITEMS = path.join(tmp, "items");
process.env.WFC_BURN_MARKER = path.join(tmp, "burn");
fs.mkdirSync(process.env.TRIAL_HOME);
fs.symlinkSync(REAL_VENDOR, path.join(process.env.TRIAL_HOME, "vendor"));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));

const repo = path.join(tmp, "repo");
fs.mkdirSync(path.join(repo, ".claude/rules"), { recursive: true });
fs.mkdirSync(path.join(repo, "sub"));
const sh = (c) => execFileSync("sh", ["-c", c], { cwd: repo }).toString();
fs.writeFileSync(path.join(repo, "slow.txt"), "slow\n");
fs.writeFileSync(path.join(repo, "CLAUDE.md"), "always stop and ask\n");
fs.writeFileSync(path.join(repo, "sub/CLAUDE.md"), "always stop and ask\n");
fs.writeFileSync(path.join(repo, ".claude/rules/a.md"), "stop and ask\n");
fs.writeFileSync(path.join(repo, ".claude/data.json"), "{}\n");
sh(
	"git init -q && git add -A -f && git -c user.name=a -c user.email=a@a commit -qm 'names the ticket'",
);
const sha = sh("git rev-parse HEAD").trim();
fs.mkdirSync(path.join(tmp, "items/1"), { recursive: true });
fs.writeFileSync(
	path.join(tmp, "items/1/item.json"),
	JSON.stringify({ repo, sha, keep: [".claude/data.json"], memoryMb: 300 }),
);
fs.mkdirSync(path.join(tmp, "items/1/give/trial"), { recursive: true });
fs.writeFileSync(path.join(tmp, "items/1/give/trial/measure.py"), "1\n");
fs.writeFileSync(path.join(tmp, "items/1/task.md"), "Make it fast. {{ASK}}\n");

const fake = path.join(tmp, "claude");
fs.writeFileSync(
	fake,
	`#!/bin/sh
cat > /tmp/prompt
n=$(cat /trial/config/n 2>/dev/null || echo 0); n=$((n+1)); echo $n > /trial/config/n
[ -n "$FAKE_SLEEP" ] && sleep $FAKE_SLEEP
[ $n -le 3 ] && echo "turn $n: $(cat /tmp/prompt)" >> slow.txt
echo '{"type":"system","subtype":"init","tools":["Bash","Edit","Read","Write"],"mcp_servers":[],"permissionMode":"dontAsk","sandbox_enabled":true,"model":"claude-opus-5-6"}'
echo '{"type":"result","subtype":"success","is_error":false,"num_turns":1,"total_cost_usd":'$n',"result":"report '$n'"}'
`,
	{ mode: 0o755 },
);

const { copyItem, readItem } = await import("./item.mjs");
const { runOne, wallBreach } = await import("./run-one.mjs");
const { fits, offUsd, readKey, runRounds } = await import("./rounds.mjs");
const run = (o) => runOne({ ...o, claude: fake, getToken: async () => "none" });
const usage = async () => ({ week: 50, session: null });
const quiet = { usage, run, say: () => undefined, pollMs: 50 };
const plan = (...rows) =>
	rows.map(([id, round, arm]) => ({
		id,
		round,
		item: 1,
		arm,
		ask: `ask ${id}`,
	}));
const home = (...p) => path.join(process.env.TRIAL_HOME, ...p);
const reset = () => {
	for (const f of ["key.jsonl", "results"])
		fs.rmSync(home(f), { recursive: true, force: true });
};
const result = (name, f) => fs.readFileSync(home("results", name, f), "utf8");
const burnOn = () => fs.writeFileSync(process.env.WFC_BURN_MARKER, "");
const burnOff = () => fs.rmSync(process.env.WFC_BURN_MARKER, { force: true });
const ids = (event) =>
	readKey()
		.filter((r) => r.event === event)
		.map((r) => r.id);

test("a copy holds one fresh commit, the kept file and no rule file", () => {
	const dir = path.join(tmp, "copy");
	copyItem(readItem(1), dir);
	const files = execFileSync("git", ["-C", `${dir}/work`, "ls-files"])
		.toString()
		.trim()
		.split("\n");
	assert.deepEqual(files, [
		".claude/data.json",
		"slow.txt",
		"trial/measure.py",
	]);
	assert.equal(
		execFileSync("git", ["-C", `${dir}/work`, "log", "--format=%s"]).toString(),
		"Start\n",
	);
});

test("a plain arm stops at the first stop; the arm is in the key and not in the result", async () => {
	reset();
	burnOn();
	assert.equal(
		await runRounds({ plan: plan(["a", 1, "extreme"]), ...quiet }),
		"finished",
	);
	const done = readKey().find((r) => r.event === "done");
	assert.match(
		result(done.name, "stop.patch"),
		/\+turn 1: Make it fast\. ask a/,
	);
	assert.equal(result(done.name, "stop.md"), "report 1");
	assert.deepEqual(fs.readdirSync(home("results", done.name)).sort(), [
		"result.json",
		"stop.md",
		"stop.patch",
	]);
	assert.doesNotMatch(result(done.name, "result.json"), /extreme/);
	assert.equal(done.costUsd, 1);
});

test("the reasonable arm is saved at its stop, then kept going to its budget and saved again", async () => {
	reset();
	await runRounds({ plan: plan(["b", 1, "reasonable"]), ...quiet });
	const done = readKey().find((r) => r.event === "done");
	assert.doesNotMatch(result(done.name, "stop.patch"), /turn 2/);
	assert.match(
		result(done.name, "kept-going.patch"),
		/\+turn 3: There is budget left for this task: about \$3\.00 of \$5\.00\./,
	);
	assert.equal(done.costUsd, 5);
	assert.equal(done.keptGoing.resumes, 4);
});

test("a finished run is not repeated", async () => {
	reset();
	await runRounds({ plan: plan(["c", 1, "none"]), ...quiet });
	await runRounds({ plan: plan(["c", 1, "none"], ["d", 1, "none"]), ...quiet });
	assert.deepEqual(ids("done"), ["c", "d"]);
	assert.deepEqual(ids("start"), ["c", "d"]);
});

test("a SIGKILL of the runner takes the agent with it, and the next start finishes the plan", async () => {
	reset();
	const planFile = path.join(tmp, "plan.jsonl");
	fs.writeFileSync(
		planFile,
		plan(["k", 1, "none"])
			.map((p) => JSON.stringify(p))
			.join("\n"),
	);
	const child = spawn(
		process.execPath,
		[
			"--input-type=module",
			"-e",
			`
		const { runRounds, readPlan } = await import("${import.meta.dirname}/rounds.mjs");
		const { runOne } = await import("${import.meta.dirname}/run-one.mjs");
		await runRounds({ plan: readPlan("${planFile}"), usage: async () => ({}), run: (o) => runOne({ ...o, item: { ...o.item, env: { FAKE_SLEEP: "60.25" } }, claude: "${fake}", getToken: async () => "none" }) });`,
		],
		{ env: process.env, stdio: "ignore" },
	);
	const sleeping = () => {
		try {
			return execFileSync("pgrep", ["-f", "^sleep 60.25"]).toString();
		} catch {
			return "";
		}
	};
	for (let i = 0; i < 100 && !sleeping(); i++)
		await new Promise((r) => setTimeout(r, 100));
	assert.notEqual(sleeping(), "");
	child.kill("SIGKILL");
	for (let i = 0; i < 50 && sleeping(); i++)
		await new Promise((r) => setTimeout(r, 100));
	assert.equal(sleeping(), "");
	const cut = readKey()[0].name;
	assert.equal(
		await runRounds({ plan: plan(["k", 1, "none"]), ...quiet }),
		"finished",
	);
	assert.deepEqual(
		readKey().map((r) => r.event),
		["start", "void", "start", "done"],
	);
	assert.equal(fs.existsSync(home("runs", cut)), false);
});

test("usage counts only while burn mode is off, and the limit pauses before the next round", async () => {
	reset();
	burnOn();
	await runRounds({ plan: plan(["e", 1, "none"]), ...quiet });
	assert.equal(offUsd(readKey()), 0);
	burnOff();
	const p = plan(["e", 1, "none"], ["f", 2, "none"], ["g", 3, "none"]);
	assert.equal(await runRounds({ plan: p, ...quiet, offLimitUsd: 1 }), "limit");
	assert.equal(offUsd(readKey()), 1);
	assert.deepEqual(ids("done"), ["e", "f"]);
	burnOn();
	assert.equal(
		await runRounds({ plan: p, ...quiet, offLimitUsd: 1 }),
		"finished",
	);
	assert.equal(offUsd(readKey()), 1);
});

test("a round waits for the plan at its limit, and never changes plan half way", async () => {
	reset();
	burnOn();
	const p = plan(["h", 1, "none"], ["i", 1, "none"], ["j", 2, "none"]);
	const full = async () => ({ week: 100, session: null });
	assert.equal(await runRounds({ plan: p, ...quiet, usage: full }), "seat");
	assert.deepEqual(ids("start"), []);
	await runRounds({ plan: p.slice(0, 1), ...quiet });
	const mine = process.env.CLAUDE_CONFIG_DIR;
	process.env.CLAUDE_CONFIG_DIR = path.join(tmp, "other-plan");
	assert.equal(await runRounds({ plan: p, ...quiet }), "seat");
	assert.equal(await runRounds({ plan: p.slice(2), ...quiet }), "finished");
	process.env.CLAUDE_CONFIG_DIR = mine;
	assert.deepEqual(ids("done"), ["h", "j"]);
});

test("a run starts only where every live run could reach its limit above the floor", () => {
	const live = [{ limitMb: 2000, heldMb: 500 }];
	assert.equal(fits({ availableMb: 4594, live, limitMb: 2000 }), true);
	assert.equal(fits({ availableMb: 4593, live, limitMb: 2000 }), false);
});

test("a start-up event with a tool, server or plugin past the wall stops the run", () => {
	const ok = {
		tools: ["Bash", "Edit", "Read", "Write", "EndConversation"],
		mcp_servers: [],
		permissionMode: "dontAsk",
		sandbox_enabled: true,
		model: "claude-opus-5-6",
	};
	assert.equal(wallBreach(ok), null);
	assert.match(
		wallBreach({ ...ok, tools: [...ok.tools, "WebFetch"] }),
		/WebFetch/,
	);
	assert.match(wallBreach({ ...ok, mcp_servers: [{ name: "x" }] }), /MCP/);
	assert.match(wallBreach({ ...ok, tools: ["Bash"] }), /missing/);
	assert.match(wallBreach({ ...ok, sandbox_enabled: false }), /sandbox/);
	assert.equal(
		wallBreach({ ...ok, plugins: [{ name: "a", path: "builtin" }] }),
		null,
	);
	assert.match(
		wallBreach({ ...ok, plugins: [{ name: "a", path: "/x" }] }),
		/plugins/,
	);
});
