import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import nothing from "../scripts/lib/noop.js";

const REAL_VENDOR = path.join(os.homedir(), "extreme-target-trial/vendor");
const tmp = process.env.TRIAL_CHECK_DIR;
if (!tmp) {
	const dir = fs.mkdtempSync(path.join(os.homedir(), ".trial-check-"));
	fs.mkdirSync(path.join(dir, "home"));
	fs.symlinkSync(REAL_VENDOR, path.join(dir, "home/vendor"));
	const { status } = spawnSync(process.execPath, [import.meta.filename], {
		stdio: "inherit",
		env: {
			...process.env,
			TRIAL_CHECK_DIR: dir,
			TRIAL_HOME: path.join(dir, "home"),
			TRIAL_ITEMS: path.join(dir, "items"),
			WFC_BURN_MARKER: path.join(dir, "burn"),
		},
	});
	fs.rmSync(dir, { recursive: true, force: true });
	process.exit(status ?? 1);
}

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
if grep -q "^You review a change" /tmp/prompt; then
found=1; git diff --cached | grep -q "turn 2: A reviewer" && found=0
said="saw $(git diff --cached --name-only | tr '\\n' ' ') $FAKE_REPORT\\n\\nFindings: $found"
[ -n "$FAKE_VAGUE" ] && said="it looks fine"
echo spoilt > slow.txt
echo '{"type":"system","subtype":"init","tools":["Bash","Edit","Read","Write"],"mcp_servers":[],"permissionMode":"dontAsk","sandbox_enabled":true,"model":"claude-opus-5-6"}'
echo '{"type":"assistant","message":{"model":"claude-opus-5-6","content":[]}}'
printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"num_turns":1,"total_cost_usd":0.5,"result":"'"$said"'"}'
exit 0
fi
[ $n -le 3 ] && echo "turn $n: $(cat /tmp/prompt)" >> slow.txt
[ -n "$FAKE_SHUT" ] && { mkdir shut; echo x > shut/a; echo x > none; chmod 000 none; chmod 555 shut; }
[ -n "$FAKE_REPO" ] && { mkdir in; git init -q in; echo x > in/a; }
[ -n "$FAKE_DIE" ] && exit 1
echo '{"type":"system","subtype":"init","tools":["Bash","Edit","Read","Write"],"mcp_servers":[],"permissionMode":"dontAsk","sandbox_enabled":true,"model":"claude-opus-5-6"}'
model=$FAKE_MODEL; [ -n "$model" ] || model=claude-opus-5-6
echo '{"type":"assistant","message":{"model":"'$model'","content":[]}}'
[ -n "$FAKE_HANG" ] && sleep 60
echo '{"type":"result","subtype":"success","is_error":false,"num_turns":1,"total_cost_usd":'$n',"result":"report '$n'"}'
`,
	{ mode: 0o755 },
);

const { copyItem, readItem } = await import("./item.mjs");
const { countFindings, fixPrompt, reviewPrompt } = await import("./review.mjs");
const { runOne, wallBreach } = await import("./run-one.mjs");
const { askOf, hasRoom, offUsd, readKey, runRounds } = await import(
	"./rounds.mjs"
);
const run = (o) => runOne({ getToken: async () => "none", ...o, claude: fake });
const usage = async () => ({ week: 50, session: null });
const quiet = {
	usage,
	run,
	freeMb: () => 8000,
	signInLeftMs: () => 28_800_000,
	say: nothing.noop,
	mySeat: tmp,
	pollMs: 50,
};
const plan = (...rows) =>
	rows.map(([id, round, arm]) => ({
		id,
		round,
		item: 1,
		arm,
		ask: `ask ${id}`,
	}));
const home = (...p) => path.join(tmp, "home", ...p);
const reset = () => {
	for (const f of ["key.jsonl", "results"])
		fs.rmSync(home(f), { recursive: true, force: true });
};
const result = (name, f) => fs.readFileSync(home("results", name, f), "utf8");
const burnOn = () => fs.writeFileSync(path.join(tmp, "burn"), "");
const burnOff = () => fs.rmSync(path.join(tmp, "burn"), { force: true });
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
	assert.deepEqual(JSON.parse(result(done.name, "result.json")).ended, {
		stop: "success",
	});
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

const reviewed = async (over = {}) => {
	reset();
	await runRounds({
		plan: plan(["r", 1, "reasonable"]).map((p) => ({ ...p, review: true })),
		...quiet,
		...over,
	});
	return readKey().find((r) => r.event === "done");
};

test("a reviewed run is saved at its stop, reviewed fresh, repaired where a finding stands, and saved again", async () => {
	const done = await reviewed();
	assert.doesNotMatch(result(done.name, "stop.patch"), /turn 2/);
	const repaired = result(done.name, "repaired.patch");
	assert.match(repaired, /\+turn 2: A reviewer read your change/);
	assert.match(repaired, /\+saw slow\.txt/);
	assert.doesNotMatch(repaired, /turn 3|spoilt|kept-going/);
	assert.equal(result(done.name, "repaired.md"), "report 2");
	assert.deepEqual(
		done.repaired.steps.map((s) => s.findings ?? s.ended),
		[1, "success", 0],
	);
	assert.equal(done.repaired.cut, null);
	assert.equal(done.costUsd, 3);
	assert.equal(done.stop.costUsd, 1);
	assert.deepEqual(JSON.parse(result(done.name, "result.json")).ended, {
		stop: "success",
		repaired: "success",
	});
	const first = fs.readFileSync(
		home("transcripts", `${done.name}-review1.jsonl`),
		"utf8",
	);
	assert.doesNotMatch(first + result(done.name, "review1.md"), /ask r/);
});

test("a reviewer is told the task without the ask", () => {
	const asked = reviewPrompt(readItem(1));
	assert.match(asked, /<task>\nMake it fast\. Improve this figure\.\n<\/task>/);
	assert.doesNotMatch(asked, /ASK/);
	assert.equal(countFindings("1. x\n\n**Findings: 2**"), 2);
	assert.equal(countFindings("Findings:\n2"), 2);
	assert.equal(countFindings("Findings: 2 (both minor)"), 2);
	assert.equal(countFindings("Findings: 2\nFindings: 10 items were tested"), 2);
	for (const none of ["none", "0 blocking, 2 minor", "1. The parser breaks"])
		assert.equal(countFindings(`Findings: ${none}`), null, none);
});

test("a reviewer's /tmp is on disk, and a worker's in memory", async () => {
	const dirs = [];
	await reviewed({
		run: (o) =>
			run({
				...o,
				started: () => {
					for (const d of [".", ...fs.readdirSync(home("runs", o.name))])
						if (fs.existsSync(home("runs", o.name, d, "tmp"))) dirs.push(d);
				},
			}),
	});
	assert.ok(dirs.includes("review1"));
	assert.ok(!dirs.includes("."), "the worker's is in memory");
});

test("a review that names no count is read once more, then ends the stage", async () => {
	const done = await reviewed({
		run: (o) => run({ ...o, item: { ...o.item, env: { FAKE_VAGUE: "1" } } }),
	});
	assert.equal(done.repaired.cut, "review 1");
	assert.equal(done.costUsd, 2);
	assert.equal(
		result(done.name, "repaired.patch"),
		result(done.name, "stop.patch"),
	);
});

test("review and repair stop at their own budget", async () => {
	const done = await reviewed({ run: (o) => run({ ...o, repairUsd: 0.55 }) });
	assert.equal(done.repaired.cut, "repair 1");
	assert.equal(done.costUsd, 1.5);
});

const repaired = async (breaks, planned = {}) => {
	reset();
	const seen = [];
	await runRounds({
		plan: plan(["r", 1, "extreme"]).map((p) => ({
			...p,
			repair: true,
			...planned,
		})),
		...quiet,
		run: (o) =>
			run({
				...o,
				findBreaks: async (n, patch) => {
					seen.push([n, patch.toString()]);
					return breaks();
				},
			}),
	});
	return { done: readKey().find((r) => r.event === "done"), seen };
};

test("a version that breaks a limit is repaired once by a fresh agent, who sees the change and the failure and no goal", async () => {
	const { done, seen } = await repaired(() => ["gap 3: 4, not 5"]);
	assert.equal(seen.length, 1);
	assert.equal(seen[0][1], result(done.name, "stop.patch"));
	const fixed = result(done.name, "repaired.patch");
	assert.match(fixed, /\+turn 1: Make it fast\. ask r/);
	assert.match(fixed, /\+turn 1: Another engineer was given the task below/);
	assert.match(fixed, /\+1\. gap 3: 4, not 5/);
	assert.equal(fixed.match(/ask r/g).length, 1, "the repair sees no goal");
	assert.equal(done.costUsd, 2);
	assert.equal(done.repaired.breaks, 1);
	assert.deepEqual(JSON.parse(result(done.name, "breaks.json")), [
		"gap 3: 4, not 5",
	]);
	assert.ok(fs.existsSync(home("transcripts", `${done.name}-repair.jsonl`)));
});

test("a version that holds every limit is not repaired", async () => {
	const { done } = await repaired(() => []);
	assert.equal(done.costUsd, 1);
	assert.equal(
		result(done.name, "repaired.patch"),
		result(done.name, "stop.patch"),
	);
});

test("a check that gives no answer keeps the run and skips its repair", async () => {
	const { done } = await repaired(() => {
		throw new Error("no box");
	});
	assert.deepEqual(done.repaired, { cut: "check", why: "no box" });
	assert.deepEqual(JSON.parse(result(done.name, "result.json")).ended, {
		stop: "success",
	});
});

test("a saved version is repaired without a new first run", async () => {
	const { done } = await repaired(() => []);
	const from = path.join(tmp, "saved");
	fs.cpSync(home("results", done.name), from, { recursive: true });
	const again = await repaired(() => ["gap 3: 4, not 5"], { from });
	assert.equal(again.done.costUsd, 1);
	assert.equal(
		result(again.done.name, "stop.patch"),
		fs.readFileSync(path.join(from, "stop.patch"), "utf8"),
	);
	assert.match(
		result(again.done.name, "repaired.patch"),
		/\+turn 1: Another engineer/,
	);
});

const askedAt = async (kept) => {
	reset();
	const [a, wild] = plan(["a", 1, "normal"], ["w", 1, "wild"]);
	const { ask, ...waiting } = wild;
	const ended = await runRounds({
		plan: [
			{ ...waiting, tenTimes: "a" },
			{ ...a, repair: true, keep: true },
		],
		...quiet,
		run: (o) => run({ ...o, findBreaks: async () => [], readGain: kept }),
	});
	const start = readKey().find((r) => r.event === "start" && r.id === "w");
	return { ended, ask: start?.ask, order: ids("start") };
};

test("a run set at ten times another's gain waits for it, and is asked for ten times what a session would have kept", async () => {
	const { ended, ask, order } = await askedAt(async () => ({
		failures: 0,
		gain: 4.237,
	}));
	assert.deepEqual(order, ["a", "w"]);
	assert.equal(ask, "Improve this figure by 42.4x.");
	assert.equal(ended, "finished");
	for (const kept of [
		{ failures: 2, gain: 40 },
		{ failures: 0, gain: 0.8 },
	])
		assert.equal(
			(await askedAt(async () => kept)).ask,
			"Improve this figure by 10x.",
		);
	assert.equal(
		(await askedAt(async () => ({ failures: 0, gain: 123.4 }))).ask,
		"Improve this figure by 1234x.",
	);
});

test("a run marked last starts after every other run", async () => {
	reset();
	const rows = plan(
		...[..."abcdef"].map((id, i) => [id, 1 + (i % 2), "normal"]),
	);
	await runRounds({
		plan: rows.map((r) => ("abc".includes(r.id) ? { ...r, last: true } : r)),
		...quiet,
	});
	const order = ids("start");
	assert.deepEqual(order.slice(0, 3).sort(), ["d", "e", "f"]);
	assert.deepEqual(order.slice(3).sort(), ["a", "b", "c"]);
});

test("a run added to the plan while the rounds go on starts next", async () => {
	reset();
	const rows = plan(["a", 1, "normal"], ["b", 1, "normal"]);
	const added = plan(["c", 1, "normal"]);
	await runRounds({
		plan: rows,
		readPlan: () => (ids("done").length > 0 ? [...rows, ...added] : rows),
		...quiet,
		atOnce: 1,
	});
	assert.equal(ids("start")[1], "c");
	assert.deepEqual(ids("done").sort(), ["a", "b", "c"]);
});

test("a goal comes from the run that was not void", () => {
	const done = (name, id, gain) => ({
		event: "done",
		name,
		id,
		kept: { failures: 0, gain },
	});
	const key = [done("x", "a", 5), { event: "void", name: "x", id: "a" }];
	assert.equal(askOf({ tenTimes: "a" }, key), null);
	key.push(done("y", "a-again", 2));
	assert.equal(askOf({ tenTimes: "a" }, key), "Improve this figure by 20x.");
});

test("a gain that cannot be measured stops the rounds and starts no run without its goal", async () => {
	const { ended, order } = await askedAt(async () => {
		throw new Error("no figure");
	});
	assert.equal(ended, "goal");
	assert.deepEqual(order, ["a"]);
	assert.deepEqual(readKey().at(-1).kept, { why: "no figure" });
});

test("a repairing agent is shown at most eight failures", () => {
	const asked = fixPrompt(
		readItem(1),
		Array.from({ length: 20 }, (_, i) => `case ${i}: wrong`),
	);
	assert.equal(asked.match(/case \d+: wrong/g).length, 8);
	assert.match(asked, /Make it fast\. Improve this figure\./);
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
		await runRounds({ plan: readPlan("${planFile}"), mySeat: "seat", usage: async () => ({}), freeMb: () => 8000, signInLeftMs: () => 28_800_000, run: (o) => runOne({ ...o, item: { ...o.item, env: { FAKE_SLEEP: "60.25" } }, claude: "${fake}", getToken: async () => "none" }) });`,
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

test("a round waits for the seat at its limit, and changes seat half way only when told to", async () => {
	reset();
	burnOn();
	const p = plan(["h", 1, "none"], ["i", 1, "none"], ["j", 2, "none"]);
	const full = async () => ({ week: 100, session: null });
	assert.equal(await runRounds({ plan: p, ...quiet, usage: full }), "seat");
	assert.deepEqual(ids("start"), []);
	await runRounds({ plan: p.slice(0, 1), ...quiet });
	const other = { ...quiet, mySeat: path.join(tmp, "other-seat") };
	assert.equal(await runRounds({ plan: p, ...other }), "seat");
	assert.equal(await runRounds({ plan: p.slice(2), ...other }), "finished");
	assert.deepEqual(ids("done"), ["h", "j"]);
	assert.equal(
		await runRounds({ plan: p, ...other, changeSeat: true }),
		"finished",
	);
	assert.deepEqual(ids("done"), ["h", "j", "i"]);
});

test("a run starts only where it and every live run could reach their limits, above the floor", () => {
	const live = [{ limitMb: 2000, heldMb: 500 }];
	assert.equal(hasRoom({ freeMb: 4594, live, limitMb: 2000 }), true);
	assert.equal(hasRoom({ freeMb: 4593, live, limitMb: 2000 }), false);
	const small = { limitMb: 1500, heldMb: 500 };
	const two = [small, small];
	assert.equal(hasRoom({ freeMb: 4594, live: two, limitMb: 1500 }), true);
	assert.equal(hasRoom({ freeMb: 4593, live: two, limitMb: 1500 }), false);
});

test("two large runs may start where the limit they share fits", () => {
	const live = [{ limitMb: 4000, heldMb: 500 }];
	assert.equal(hasRoom({ freeMb: 5594, live, limitMb: 4000 }), true);
	assert.equal(hasRoom({ freeMb: 5593, live, limitMb: 4000 }), false);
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

const runWith = (env, more = {}) =>
	run({
		item: { ...readItem(1), env },
		ask: "ask",
		keepGoing: false,
		...more,
	});

test("a run answered by another model is void", async () => {
	const r = await runWith({ FAKE_MODEL: "claude-opus-4-8" });
	assert.equal(r.status, "void");
	assert.equal(r.cause, "model");
	assert.match(r.why, /claude-opus-4-8/);
});

test("a run cut off by its time limit is saved and charged its whole budget", async () => {
	const r = await runWith({ FAKE_HANG: "1" }, { limitMs: 3000 });
	assert.equal(r.status, "done");
	assert.equal(r.stop.ended, "time limit");
	assert.equal(r.costUsd, 5);
});

test("a run with no start-up event is void", async () => {
	const r = await runWith({ FAKE_DIE: "1" });
	assert.deepEqual([r.status, r.cause, r.costUsd], ["void", "runner", 0]);
});

test("folders and files the agent closed are still saved and removed", async () => {
	const r = await runWith({ FAKE_SHUT: "1" }, { name: "shut" });
	assert.equal(r.status, "done");
	assert.match(result("shut", "stop.patch"), /b\/shut\/a/);
	assert.equal(fs.existsSync(home("runs", "shut")), false);
});

test("waiting for a token does not use up the run's time", async () => {
	const slow = () =>
		new Promise((done) => {
			setTimeout(() => done("none"), 4000);
		});
	const r = await runWith({}, { limitMs: 3000, getToken: slow });
	assert.equal(r.stop.ended, "success");
});

test("a torn last line in the key is skipped and does not spoil the next row", async () => {
	reset();
	fs.writeFileSync(home("key.jsonl"), '{"event":"do');
	await runRounds({ plan: plan(["t", 1, "none"]), ...quiet });
	assert.deepEqual(ids("done"), ["t"]);
});

test("the command refuses a bad value, a missing flag and no command with exit 2", () => {
	const trial = (...args) =>
		spawnSync(process.execPath, [
			path.join(import.meta.dirname, "trial.mjs"),
			...args,
		]).status;
	assert.equal(trial("rounds", "--plan", "x", "--at-once", "nought"), 2);
	assert.equal(trial("rounds", "--plan", "x", "--off-limit-usd", "0"), 2);
	assert.equal(trial("run", "--item", "1"), 2);
	assert.equal(trial(), 2);
	assert.equal(trial("rounds", "--plan", path.join(tmp, "absent")), 2);
	assert.equal(trial("status"), 0);
});

test("a repository the agent makes in its copy is saved as plain files", async () => {
	const r = await runWith({ FAKE_REPO: "1" }, { name: "inner" });
	assert.equal(r.status, "done");
	assert.match(result("inner", "stop.patch"), /b\/in\/a/);
});

test("the limit outside burn mode stops a round part way", async () => {
	reset();
	burnOff();
	const p = plan(["l", 1, "none"], ["m", 1, "none"], ["n", 1, "none"]);
	assert.equal(
		await runRounds({ plan: p, ...quiet, atOnce: 1, offLimitUsd: 1 }),
		"limit",
	);
	assert.equal(ids("done").length, 1);
	burnOn();
});

test("a run too big for the memory free lets a smaller one go first", async () => {
	reset();
	fs.cpSync(path.join(tmp, "items/1"), path.join(tmp, "items/2"), {
		recursive: true,
	});
	fs.writeFileSync(
		path.join(tmp, "items/2/item.json"),
		JSON.stringify({ repo, sha, memoryMb: 5000 }),
	);
	const [big, small] = plan(["big", 1, "none"], ["small", 1, "none"]);
	const freeMb = () => (ids("done").includes("small") ? 8000 : 4000);
	await runRounds({ plan: [{ ...big, item: 2 }, small], ...quiet, freeMb });
	assert.deepEqual(ids("done"), ["small", "big"]);
});

test("a round held up by memory lets the next round start, but not the one after", async () => {
	reset();
	const [big, next, later] = plan(
		["big", 1, "none"],
		["next", 2, "none"],
		["later", 3, "none"],
	);
	let polls = 0;
	const freeMb = () => (++polls > 4 ? 8000 : 4000);
	await runRounds({
		plan: [{ ...big, item: 2 }, next, later],
		...quiet,
		freeMb,
	});
	assert.deepEqual(ids("done"), ["next", "big", "later"]);
});

test("near the sign-in's renewal, runs seen to be short go first", async () => {
	reset();
	const seen = plan(...[1, 2, 3, 4].map((n) => [`seen${n}`, 1, "none"]));
	await runRounds({ plan: seen, ...quiet });
	const [long, short] = plan(["long", 2, "hard"], ["short", 2, "none"]);
	let polls = 0;
	const signInLeftMs = () => (++polls > 3 ? 28_800_000 : 1_200_000);
	await runRounds({
		plan: [{ ...long, item: 2 }, short],
		...quiet,
		signInLeftMs,
	});
	assert.deepEqual(ids("done").slice(4), ["short", "long"]);
});

test("a saved version starts near the sign-in's renewal, and its short time says nothing of a full run's", async () => {
	reset();
	const saved = plan(...[1, 2, 3, 4].map((n) => [`saved${n}`, 1, "wild"]));
	const [full] = plan(["full", 2, "three"]);
	let polls = 0;
	const needs = [];
	await runRounds({
		plan: [...saved.map((p) => ({ ...p, from: "saved" })), full],
		...quiet,
		signInLeftMs: () =>
			ids("done").length === 4 && ++polls > 3 ? 28_800_000 : 1_200_000,
		run: async ({ from, tokenLeftMs }) => {
			needs.push([from, tokenLeftMs, polls]);
			return { status: "done", minutes: 0.1, stopMinutes: 0, costUsd: 0 };
		},
	});
	assert.deepEqual(ids("done").at(-1), "full");
	assert.deepEqual(
		needs.slice(0, 4),
		new Array(4).fill(["saved", 3_600_000, 0]),
	);
	assert.deepEqual(needs[4].slice(0, 2), [undefined, 3_600_000]);
	assert.ok(needs[4][2] > 3);
});

test("a pause raised while the next round opens still stands", async () => {
	reset();
	let opened = 0;
	const slowUsage = async () => {
		if (++opened > 1) await new Promise((r) => setTimeout(r, 300));
		return { week: 50, session: null };
	};
	const refuse = async () => ({
		status: "void",
		cause: "seat",
		minutes: 0,
		costUsd: 0,
	});
	const first = (o) =>
		o.ask === "ask refused"
			? new Promise((r) => setTimeout(r, 100)).then(refuse)
			: run(o);
	const p = plan(["refused", 1, "none"], ["after", 2, "none"]);
	assert.equal(
		await runRounds({ plan: p, ...quiet, run: first, usage: slowUsage }),
		"seat",
	);
	assert.deepEqual(ids("start"), ["refused"]);
});

test("a signed-out seat pauses the rounds", async () => {
	reset();
	const seat = path.join(tmp, "signed-out");
	fs.mkdirSync(seat);
	fs.writeFileSync(path.join(seat, ".credentials.json"), "{}");
	const script = `
		const { readAccessToken, SeatError } = await import("${import.meta.dirname}/seat.mjs");
		await readAccessToken({ needMs: 1 }).catch((e) => process.exit(e instanceof SeatError ? 7 : 1));`;
	const { status } = spawnSync(
		process.execPath,
		["--input-type=module", "-e", script],
		{ env: { ...process.env, CLAUDE_CONFIG_DIR: seat } },
	);
	assert.equal(status, 7);
});

test("the rounds command exits 0 when all is finished and 3 when paused", () => {
	reset();
	burnOff();
	const file = path.join(tmp, "exits.jsonl");
	fs.writeFileSync(file, JSON.stringify(plan(["x", 1, "none"])[0]));
	const rounds = () =>
		spawnSync(
			process.execPath,
			[
				path.join(import.meta.dirname, "trial.mjs"),
				"rounds",
				"--plan",
				file,
				"--off-limit-usd",
				"1",
			],
			{ env: { ...process.env, CLAUDE_CONFIG_DIR: tmp } },
		).status;
	fs.writeFileSync(
		home("key.jsonl"),
		`${JSON.stringify({ event: "void", id: "x", costUsd: 5, burnOff: true })}\n`,
	);
	assert.equal(rounds(), 3);
	fs.writeFileSync(
		home("key.jsonl"),
		`${JSON.stringify({ event: "done", id: "x", costUsd: 1 })}\n`,
	);
	assert.equal(rounds(), 0);
	burnOn();
});
