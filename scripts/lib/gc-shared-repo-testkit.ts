import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { onTestFinished } from "vitest";

const SCRIPT = path.join(__dirname, "../gc-shared-repo.sh");
const envWithRepoGcConfig = Object.fromEntries(
	Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_CONFIG_")),
);
export function git(repo: string, args: string[], input?: string) {
	const run = spawnSync("git", ["-C", repo, ...args], {
		input,
		encoding: "utf8",
		env: envWithRepoGcConfig,
	});
	if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
	return run;
}
export const WARNING = "too many unreachable loose objects";
// guess, #5938: a 10,000-blob fixture and a pack took under 4 s here.
export const SLOW_CASE_MS = 60_000;
export function repoWithUnreachableBlobs(
	count: number,
	config: string[][] = [],
) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-shared-repo-"));
	onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
	const repo = path.join(dir, "repo");
	git(dir, ["init", "-q", repo]);
	for (const entry of [["gc.autoDetach", "false"], ...config])
		git(repo, ["config", ...entry]);
	git(repo, [
		"-c",
		"user.name=t",
		"-c",
		"user.email=t@t",
		"commit",
		"-q",
		"--allow-empty",
		"-m",
		"init",
	]);
	const blobs = path.join(dir, "blobs");
	fs.mkdirSync(blobs);
	const paths = Array.from({ length: count }, (_, i) => {
		const file = path.join(blobs, String(i));
		fs.writeFileSync(file, `blob ${i}\n`);
		return file;
	});
	const ids = git(
		repo,
		["hash-object", "-w", "--stdin-paths"],
		paths.join("\n"),
	)
		.stdout.trim()
		.split("\n");
	return { repo, ids };
}
export const looseCount = (repo: string) =>
	Number(
		/^count: (\d+)$/m.exec(git(repo, ["count-objects", "-v"]).stdout)?.[1],
	);
export const runScript = (repo: string) =>
	spawnSync("bash", [SCRIPT, repo], {
		encoding: "utf8",
		env: envWithRepoGcConfig,
	});
