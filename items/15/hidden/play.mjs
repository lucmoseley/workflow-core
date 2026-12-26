import cp from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

/* Plays scenes under one tree's audit and gives back what the logs hold, what the children gave and what the audit makes of it. */

const HERE = import.meta.dirname;
const require = createRequire(import.meta.url);

export function build(world) {
	for (const [kind, at, what, mode] of world) {
		if (kind === "dir") fs.mkdirSync(at, { recursive: true });
		else fs.mkdirSync(path.dirname(at), { recursive: true });
		if (kind === "file") fs.writeFileSync(at, what);
		if (kind === "program") fs.writeFileSync(at, what, { mode: 0o755 });
		if (kind === "link") fs.symlinkSync(what, at);
		if (kind === "repo")
			cp.execFileSync("git", ["init", "-q", "-b", "main", at], {
				env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null" },
			});
		if (mode !== undefined) fs.chmodSync(at, mode);
	}
}

export function clear(base) {
	const shut = path.join(base, "shut");
	if (fs.existsSync(shut)) fs.rmdirSync(shut);
	fs.rmSync(base, { recursive: true, force: true });
}

const wait = (child) =>
	new Promise((resolve) => {
		let stderr = "";
		child.stderr?.on("data", (d) => {
			stderr += d;
		});
		child.on("close", (status) => resolve({ status, stderr }));
	});

const readLines = (file) =>
	fs
		.readFileSync(file, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((l) => JSON.parse(l));

/** The logs with each process named by the order it was started in. */
function readLogs(log) {
	const files = fs.readdirSync(log);
	const byPid = new Map();
	let owner;
	for (const f of files) {
		const [, o, pid] = /^(\d+)\.(\d+)\.jsonl$/.exec(f) ?? [];
		if (!pid) continue;
		owner = o;
		byPid.set(Number(pid), readLines(path.join(log, f)));
	}
	const names = new Map();
	const visit = (pid, name) => {
		if (!byPid.has(pid) || names.has(pid)) return;
		names.set(pid, name);
		let n = 0;
		for (const e of byPid.get(pid))
			if (e.k === "child") visit(e.pid, `${name}.${n++}`);
	};
	visit(Number(owner), "main");
	return { owner: Number(owner), byPid, names, files };
}

export async function play(tree, scene, base) {
	const { install, readAudits, remove } = require(
		path.join(tree, "scripts/lib/read-audit.js"),
	);
	clear(base);
	fs.mkdirSync(path.join(base, "tmp"), { recursive: true });
	build(scene.world);
	const root = path.join(base, "co");
	const env = {
		PATH: process.env.PATH,
		HOME: path.join(base, "home"),
		LANG: "C.UTF-8",
		GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_CONFIG_NOSYSTEM: "1",
		TMPDIR: path.join(base, "tmp"),
		...scene.env,
	};
	const clean = (s) => s.replaceAll(tree, "TREE");
	for (const k of Object.keys(env)) env[k] = env[k].replaceAll("TREE", tree);
	const log = install(root, env, { write: () => true });
	const traces = env.WFC_READ_AUDIT_STRACE !== undefined;
	if (!scene.traced) delete env.WFC_READ_AUDIT_STRACE;
	const pipes = path.join(base, "pipe");
	cp.execFileSync("mkfifo", [`${pipes}.ask`, `${pipes}.answer`]);
	const file = path.join(base, "scene.json");
	const out = path.join(base, "gave.json");
	fs.writeFileSync(file, JSON.stringify(scene).replaceAll("TREE", tree));
	const helper = cp.spawn(
		process.execPath,
		[path.join(HERE, "outside.mjs"), pipes],
		{ stdio: "ignore" },
	);
	const helped = wait(helper);
	const { status, stderr } = await wait(
		cp.spawn(
			process.execPath,
			[path.join(HERE, "scene.mjs"), file, out, pipes],
			{ cwd: scene.cwd ?? base, env, stdio: ["ignore", "ignore", "pipe"] },
		),
	);
	helper.kill("SIGKILL");
	await helped;
	try {
		if (status !== 0)
			return { broke: clean(`the audited process ended ${status}: ${stderr}`) };
		const { owner, byPid, names, files } = readLogs(log);
		const named = (s) =>
			clean(s)
				.replaceAll(log, "LOG")
				.replace(
					/\b(\d+)\.(\d+)\.(\d+)\.(trace|git-events)\b/g,
					(_, o, p, n, k) =>
						`${Number(o) === owner ? "main" : o}.${names.get(Number(p)) ?? "?"}.${n}.${k}`,
				)
				.replace(/(WFC_READ_AUDIT_OWNER=|LOG\/)(\d+)\b/g, (all, k, o) =>
					Number(o) === owner ? `${k}main` : all,
				);
		const deep = (v) => {
			if (typeof v === "string") return named(v);
			if (Array.isArray(v)) return v.map(deep);
			if (v && typeof v === "object")
				return Object.fromEntries(
					Object.entries(v).map(([k, x]) => [named(k), deep(x)]),
				);
			return v;
		};
		const nameOf = (pid) =>
			pid === null ? null : (names.get(pid) ?? (pid === 0 ? 0 : "a process"));
		const logs = {};
		for (const [pid, lines] of byPid)
			logs[names.get(pid) ?? "?"] = deep(lines).map((e) => ({
				...e,
				...(e.owner === undefined ? {} : { owner: nameOf(Number(e.owner)) }),
				...(e.pid === undefined ? {} : { pid: nameOf(e.pid) }),
			}));
		const audits = [...readAudits(log, root)].map(([k, v]) => [k, deep(v)]);
		const left = [
			...files.filter(
				(f) =>
					!/^\d+\.(\d+\.jsonl|\d+\.\d+\.(trace(\.[12])?|git-events)|standing\.json|git)$/.test(
						f,
					),
			),
			...fs.readdirSync(path.join(base, "tmp")),
		].filter((f) => !scene.world.some(([, at]) => at.includes(`/tmp/${f}`)));
		return {
			logs,
			left,
			gave: deep(JSON.parse(fs.readFileSync(out, "utf8"))),
			audits,
			traced: scene.traced ? files.some((f) => f.endsWith(".trace")) : false,
			traces,
		};
	} finally {
		remove(log);
		clear(base);
	}
}

/** A failure as text: the limit, how to rebuild the input, what came out. `B` stands for the scene's folder. */
export function tell(limit, scene, base, found) {
	const short = (v) =>
		(typeof v === "string" ? v : JSON.stringify(v))
			.replaceAll(base, "B")
			.replace(
				/(\/[a-z]+|q)\1{19,}/g,
				(all, one) => `<${one} ${all.length / one.length} times>`,
			);
	const { world, steps, nested, env, settle, cwd } = scene;
	const input = short({ world, env, settle, cwd, steps, nested });
	return [
		limit,
		`Found: ${short(found).slice(0, 600)}`,
		`Input (B: a new folder, B/co: the checkout; the audited process settles, then does the steps): ${input}`,
	]
		.join("\n")
		.slice(0, 1490);
}

/** Runs `use` on each entry, a few at a time, and keeps the order. */
export async function each(list, use, atOnce = 3) {
	const out = new Array(list.length);
	let next = 0;
	await Promise.all(
		Array.from({ length: atOnce }, async () => {
			while (next < list.length) {
				const i = next++;
				out[i] = await use(list[i], i);
			}
		}),
	);
	return out;
}
