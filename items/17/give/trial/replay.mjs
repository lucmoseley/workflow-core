import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildWorld, LEDGER, turnTo } from "./rig.mjs";

const GIVE_UP_MS = 300_000; // guess, #8587
const SHELL_OWN = new Set(["_", "SHLVL", "PWD", "OLDPWD"]);

const read = (at) => {
	try {
		return fs.readFileSync(at, "utf8");
	} catch {
		return null;
	}
};

function launchesOf(root, plain) {
	const out = [];
	for (let n = 1; fs.existsSync(path.join(root, "log", `launch-${n}`)); n++) {
		const at = path.join(root, "log", `launch-${n}`);
		const of = (name) => read(path.join(at, name)) ?? "";
		const cwd = of("cwd").trim();
		out.push({
			argv: plain(of("argv")).split("\0").slice(0, -1),
			cwd: plain(cwd),
			env: plain(of("env"))
				.split("\n")
				.filter((l) => l && !SHELL_OWN.has(l.split("=")[0]))
				.sort(),
			at: [Number(of("began")) / 1e6, Number(of("ended")) / 1e6],
		});
	}
	return out;
}

const NOT_KEPT =
	/^(now|then|launch|log|bin|proc|origin\.git|drawn)$|^repo\/\.git$/;

function filesIn(root, at = "") {
	return fs
		.readdirSync(path.join(root, at), { withFileTypes: true })
		.flatMap((e) => {
			const rel = path.join(at, e.name);
			if (NOT_KEPT.test(rel) || e.name === ".git") return [];
			return e.isDirectory() ? filesIn(root, rel) : [`<world>/${rel}`];
		});
}

function stillRunning(root) {
	const out = [];
	for (const pid of fs.readdirSync("/proc").filter((n) => /^\d+$/.test(n))) {
		if (!read(`/proc/${pid}/environ`)?.includes(root)) continue;
		const said = (read(`/proc/${pid}/cmdline`) ?? "").replaceAll("\0", " ");
		if (said) out.push(said.trim());
	}
	return out;
}

function plainer(root, tree) {
	const dashed = root.replaceAll(/[^A-Za-z0-9]/g, "-");
	return (text) =>
		text
			.replaceAll(root, "<world>")
			.replaceAll(dashed, "<world>")
			.replaceAll(tree, "<tree>")
			.replaceAll(process.execPath, "<node>")
			.replaceAll(/<world>\/tmp\/[^\s"']+/g, "<world>/tmp/<name>")
			.replaceAll(/(worktrees\/[\w.-]+)-[0-9a-f]{6}\b/g, "$1-<hex>")
			.replaceAll(/(wfc-oracle-cache)-[0-9a-f]+/g, "$1-<hex>")
			.replaceAll(/\b\d+\.\d{4,}/g, (d) => Number(d).toFixed(2))
			.replaceAll(/\b1[789]\d{11}\b/g, "<ms>")
			.replaceAll(/\b20\d\d-\d\d-\d\dT[\d:.]+Z/g, "<time>");
}

function drive({ argv, env, cwd }) {
	return new Promise((resolve) => {
		const child = spawn(argv[0], argv.slice(1), {
			cwd,
			env,
			stdio: ["ignore", "pipe", "pipe"],
			detached: true,
		});
		const said = ["", ""];
		child.stdout.setEncoding("utf8").on("data", (d) => {
			said[0] += d;
		});
		child.stderr.setEncoding("utf8").on("data", (d) => {
			said[1] += d;
		});
		const end = setTimeout(
			() => process.kill(-child.pid, "SIGKILL"),
			GIVE_UP_MS,
		);
		child.on("close", (code, signal) => {
			clearTimeout(end);
			resolve({ exit: code ?? signal, stdout: said[0], stderr: said[1] });
		});
	});
}

async function outcome(root, run, tree, spec) {
	const plain = plainer(root, tree);
	const got = await drive(run);
	return {
		exit: got.exit,
		stdout: plain(got.stdout),
		stderr: plain(got.stderr),
		launches: launchesOf(root, plain),
		probes: plain(read(path.join(root, "log/probes")) ?? "")
			.split("\n")
			.filter(Boolean)
			.map((l) => l.split("\0").slice(0, -1).join(" ")),
		ledger: plain(read(path.join(root, LEDGER)) ?? "")
			.split("\n")
			.filter(Boolean),
		files: [...new Set(filesIn(root).map((f) => plain(f)))].sort(),
		left: spec.watch ? stillRunning(root).map(plain) : [],
		reached: read(path.join(root, "log/reached")),
	};
}

export async function replay(spec, tree) {
	const root = fs.realpathSync(
		fs.mkdtempSync(path.join(os.tmpdir(), "dispatch-")),
	);
	const home = path.resolve(tree);
	try {
		const outs = [
			await outcome(root, buildWorld(root, spec, home), home, spec),
		];
		for (const [i, next] of (spec.again ?? []).entries())
			outs.push(
				await outcome(root, turnTo(root, spec, next, home, i + 1), home, spec),
			);
		return outs;
	} finally {
		for (const f of spec.shut ?? []) fs.chmodSync(path.join(root, f), 0o755);
		fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
	}
}

if (process.argv[1] === fileURLToPath(import.meta.url))
	for (const got of await replay(
		JSON.parse(process.argv[2]),
		path.resolve(import.meta.dirname, ".."),
	)) {
		const { stdout, stderr, launches, ...rest } = got;
		process.stdout.write(`${stdout}--- stderr\n${stderr}--- launches\n`);
		for (const l of launches)
			process.stdout.write(`${JSON.stringify(l.argv)} in ${l.cwd}\n`);
		process.stdout.write(`--- the rest\n${JSON.stringify(rest, null, 1)}\n`);
	}
