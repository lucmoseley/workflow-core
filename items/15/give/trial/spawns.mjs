import cp from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/* The measured test process: starts every child of the plan, as the suite does. */

const plan = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const audit = globalThis.__wfcReadAudit;
audit?.settle();
audit?.claim(path.join(plan.root, "scripts", "x.test.js"));

const runLater = (file, args, options, input) =>
	new Promise((resolve, reject) => {
		const child = cp.spawn(file, args, options);
		child.stdout.resume();
		child.stderr.resume();
		child.on("error", reject);
		child.on("close", (status) => resolve({ status }));
		if (input !== undefined) child.stdin.write(input);
		child.stdin.end();
	});

for (const [i, one] of plan.spawns.entries()) {
	const { file, args, cwd, input } = one;
	const env = { ...process.env, ...one.set };
	const ended = one.async
		? await runLater(file, args, { cwd, env }, input)
		: cp.spawnSync(file, args, { cwd, env, input });
	if (ended.status !== 0) throw new Error(`${file} ended ${ended.status}`);
	if (i % 32 === 31) {
		const dir = fs.mkdtempSync(path.join(plan.temp, "new-"));
		fs.writeFileSync(path.join(dir, "a.txt"), "a");
		fs.rmSync(dir, { recursive: true });
	}
}
