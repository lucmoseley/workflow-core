// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { localTester } from "./local-tester.js";
import {
	BATCH0,
	commit,
	config,
	localTesterSandbox,
	recordingExec,
	tmp,
	work,
	write,
} from "./local-tester-testkit.ts";
import { buildRouteTable } from "./route-table-testkit.ts";
import { admitted } from "./suite-slot-fake.ts";
import { LANDER_WORKTREE } from "./worktree-dirs.js";

localTesterSandbox();

const SHARDED_RUNNER = `const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const flag = process.argv.find((a) => a.startsWith("--shard="));
const [k, n] = flag ? flag.slice(8).split("/").map(Number) : [1, 1];
const files = fs.readdirSync(".").filter((f) => f.endsWith(".check.js")).sort().filter((_, i) => i % n === k - 1);
fs.appendFileSync("../shards.log", (flag ?? "whole") + " " + files.join(",") + "\\n");
let red = false;
for (const f of files) {
	try { execFileSync("node", [f], { stdio: "ignore" }); }
	catch { red = true; console.log(" FAIL  " + f + " > it fails"); }
}
process.exit(red ? 1 : 0);
`;

it("splits the whole run into fullTestShards shards, each in a slot of its own, red where either is (#2996)", async () => {
	write("shard.js", SHARDED_RUNNER);
	write("b.check.js", "throw new Error('red');");
	config({
		commands: { test: "node shard.js" },
		fullTestShards: 2,
	});
	const sharded = commit("sharded");
	const { log, admit } = admitted();
	const tester = localTester({ root: work, admit, exec: recordingExec().exec });

	expect(await tester.verdict(BATCH0, sharded)).toEqual({
		kind: "red",
		files: ["b.check.js"],
		failures: [{ file: "b.check.js", test: "it fails" }],
	});
	expect(log).toEqual([
		"hold",
		"spawned",
		"release",
		"hold",
		"spawned",
		"release",
	]);
	const shardsLog = path.join(work, ".claude", "worktrees", "shards.log");
	expect(fs.readFileSync(shardsLog, "utf8")).toBe(
		"--shard=1/2 a.check.js\n--shard=2/2 b.check.js\n",
	);

	fs.rmSync(shardsLog);
	expect(await tester.verdict(BATCH0, sharded, ["b.check.js"])).toMatchObject({
		kind: "red",
	});
	expect(fs.readFileSync(shardsLog, "utf8")).toBe(
		"whole a.check.js,b.check.js\n",
	);
});

it("hands every shard of a whole run the one timings file it resolved once, and a named run none (#4579)", async () => {
	write(
		"packs.js",
		`require("node:fs").appendFileSync("../packs.log", (process.argv[2] ?? "whole") + " " + (process.env.WFC_SHARD_TIMINGS ?? "none") + "\\n");`,
	);
	config({ commands: { test: "node packs.js" }, fullTestShards: 2 });
	const sharded = commit("packed");
	const asked: string[] = [];
	const tester = localTester({
		root: work,
		admit: admitted().admit,
		exec: recordingExec().exec,
		timings: (dir) => {
			asked.push(dir);
			return `/timings/${asked.length}.csv`;
		},
	});
	vi.stubEnv("WFC_SHARD_TIMINGS", undefined);

	expect(await tester.verdict(BATCH0, sharded)).toEqual({ kind: "green" });
	expect(await tester.verdict(BATCH0, sharded, ["packs.js"])).toEqual({
		kind: "green",
	});
	expect(asked).toEqual([path.join(work, LANDER_WORKTREE)]);
	expect(
		fs.readFileSync(
			path.join(work, ".claude", "worktrees", "packs.log"),
			"utf8",
		),
	).toBe(
		"--shard=1/2 /timings/1.csv\n--shard=2/2 /timings/1.csv\npacks.js none\n",
	);
});

it("runs the Python suite after the last shard alone, where Python is routed (#2996)", async () => {
	write("shard.js", SHARDED_RUNNER);
	const pytest = path.join(tmp, "fake-pytest.js");
	fs.writeFileSync(
		pytest,
		`require("node:fs").appendFileSync("../shards.log", "python\\n");`,
	);
	write("test_a.py", "");
	write(
		"docs/code-standards.md",
		buildRouteTable({ "**/test_*.py": "test", "**/*.py": "program" }),
	);
	config({
		commands: { test: "node shard.js" },
		fullTestShards: 2,
	});
	const routed = commit("sharded python");

	expect(
		await localTester({
			root: work,
			admit: admitted().admit,
			exec: recordingExec().exec,
			pytest,
		}).verdict(BATCH0, routed),
	).toEqual({ kind: "green" });
	expect(
		fs.readFileSync(
			path.join(work, ".claude", "worktrees", "shards.log"),
			"utf8",
		),
	).toBe("--shard=1/2 a.check.js\n--shard=2/2 \npython\n");
});

it("names an earlier shard's failing files where a later one reaches no verdict, never calling it red (#2996)", async () => {
	write(
		"halves.js",
		`if (process.argv.includes("--shard=1/2")) { console.log(" FAIL  a.check.js > it fails"); process.exit(1); }
console.error("SUITE CEILING — killed 840s after vitest spawned"); process.exit(1);`,
	);
	config({ commands: { test: "node halves.js" }, fullTestShards: 2 });
	const halves = commit("red then killed");

	expect(
		await localTester({
			root: work,
			admit: admitted().admit,
			exec: recordingExec().exec,
		}).verdict(BATCH0, halves),
	).toEqual({
		kind: "unknown",
		reason:
			"node halves.js --shard=2/2 exited 1 killed: SUITE CEILING — killed 840s after vitest spawned, after a.check.js failed",
	});
});

it("names the shard that reached no verdict, and runs no later shard (#2996)", async () => {
	write(
		"ceiling.js",
		`console.error("SUITE CEILING — killed 840s after vitest spawned"); process.exit(1);`,
	);
	config({ commands: { test: "node ceiling.js" }, fullTestShards: 2 });
	const killed = commit("killed shard");
	const { log, admit } = admitted();

	expect(
		await localTester({
			root: work,
			admit,
			exec: recordingExec().exec,
		}).verdict(BATCH0, killed),
	).toEqual({
		kind: "unknown",
		reason:
			"node ceiling.js --shard=1/2 exited 1 killed: SUITE CEILING — killed 840s after vitest spawned",
	});
	expect(log.filter((l) => l === "hold")).toHaveLength(1);
});

it("names the suite ceiling as no verdict, never red, where the ceiling killed the run (#2696)", async () => {
	write(
		"ceiling.js",
		`console.error("SUITE CEILING — killed 840s after vitest spawned"); process.exit(1);`,
	);
	config({ commands: { test: "node ceiling.js" } });
	const killed = commit("killed");
	const tester = localTester({
		root: work,
		admit: admitted().admit,
		exec: recordingExec().exec,
	});

	expect(await tester.verdict(BATCH0, killed)).toEqual({
		kind: "unknown",
		reason:
			"node ceiling.js exited 1 killed: SUITE CEILING — killed 840s after vitest spawned",
	});
});
