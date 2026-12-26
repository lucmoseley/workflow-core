import cp from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";

/* The audited process: does the steps of one scene in order and keeps what each child gave back. */

const [, , sceneFile, outFile, pipes, nested] = process.argv;
const scene = JSON.parse(fs.readFileSync(sceneFile, "utf8"));
const audit = globalThis.__wfcReadAudit;
const gave = [];
const cjsFs = createRequire(import.meta.url)("node:fs");

const callFs = async ({ fn, shape = "sync", args }) => {
	try {
		if (shape === "promise") await cjsFs.promises[fn](...args);
		else if (shape === "callback")
			await new Promise((resolve, reject) =>
				cjsFs[fn](...args, (e) => (e ? reject(e) : resolve())),
			);
		else cjsFs[`${fn}Sync`](...args);
		return "ok";
	} catch (e) {
		return e.code ?? String(e);
	}
};

const askOutside = (step) => {
	fs.writeFileSync(`${pipes}.ask`, JSON.stringify(step));
	return fs.readFileSync(`${pipes}.answer`, "utf8");
};

const shown = ({ status, signal, stdout, stderr, error }) => ({
	status,
	signal,
	stdout: String(stdout ?? ""),
	stderr: String(stderr ?? ""),
	/* Whether a child that reads no input ends before it is written is chance. */
	...(error && error.code !== "EPIPE" ? { error: error.code } : {}),
});

const startLater = (step, options) =>
	new Promise((resolve, reject) => {
		let child;
		try {
			child = cp.spawn(step.file, step.args ?? [], options);
		} catch (e) {
			resolve(shown({ error: e }));
			return;
		}
		const out = { stdout: "", stderr: "" };
		let error;
		for (const name of ["stdout", "stderr"])
			child[name]?.on("data", (d) => {
				out[name] += d;
			});
		child.on("error", (e) => {
			error = e;
			if (child.pid === undefined) resolve(shown({ ...out, error }));
		});
		child.stdin?.on("error", (e) => {
			error ??= e;
		});
		child.on("close", (status, signal) =>
			resolve(shown({ status, signal, ...out, error })),
		);
		const feed = async () => {
			for (const part of step.writes ?? []) {
				if (part.step) await doStep(part.step);
				else
					await new Promise((done) =>
						child.stdin.write(
							part.bytes ? Buffer.from(part.text) : part.text,
							part.as ?? "utf8",
							done,
						),
					);
			}
			if (step.kill) child.kill(step.kill);
			child.stdin?.end();
		};
		feed().catch(reject);
	});

async function doStep(step) {
	switch (step.do) {
		case "fs":
			return callFs(step);
		case "outside":
			return askOutside(step);
		case "env":
			for (const [k, v] of Object.entries(step.set ?? {})) process.env[k] = v;
			for (const k of step.drop ?? []) delete process.env[k];
			return "ok";
		case "chdir":
			process.chdir(step.to);
			return "ok";
		case "settle":
			audit.settle();
			return "ok";
		case "worker":
			await new Promise((resolve) =>
				new Worker("0", { eval: true, env: {} }).on("exit", resolve),
			);
			return "ok";
		case "spawn": {
			const env = step.only ?? { ...process.env, ...step.set };
			for (const k of step.drop ?? []) delete env[k];
			const options = { env, stdio: step.stdio, argv0: step.argv0 };
			if (step.cwd !== undefined) options.cwd = step.cwd;
			if (step.later) return startLater(step, options);
			if (step.input !== undefined) options.input = step.input;
			return shown(cp.spawnSync(step.file, step.args ?? [], options));
		}
		default:
			throw new Error(`no step ${step.do}`);
	}
}

const steps = nested ? scene.nested : scene.steps;
if (!nested && scene.settle !== false) audit.settle();
if (!nested) audit.claim(scene.claim);
for (const step of steps)
	gave.push(
		step.together
			? await Promise.all(step.together.map(doStep))
			: await doStep(step),
	);
if (outFile) fs.writeFileSync(outFile, JSON.stringify(gave));
else console.log(JSON.stringify(gave));
