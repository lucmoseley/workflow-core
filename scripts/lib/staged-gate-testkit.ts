import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach } from "vitest";
import { copyBiomeConfig } from "./biome-config-testkit.ts";
import { defineTemplate } from "./git-fixture.ts";
import { buildMeminfo } from "./meminfo-fake.ts";
import { writeCheckerDelegates } from "./precommit-gate-testkit.ts";

export const ROOT = path.join(__dirname, "..", "..");
export const CHECK_STAGED: string = JSON.parse(
	fs.readFileSync(path.join(ROOT, "package.json"), "utf8"),
).scripts["check:staged"];

export const temps: string[] = [];

export function writeMeminfo(availableMb: number): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "staged-gate-mem-"));
	temps.push(dir);
	const file = path.join(dir, "meminfo");
	fs.writeFileSync(
		file,
		buildMeminfo({ availableMb, swapTotalMb: 0, swapFreeMb: 0 }),
	);
	return file;
}

export const removeTempsPerCase = () =>
	afterEach(() => {
		for (const t of temps.splice(0))
			fs.rmSync(t, { recursive: true, force: true });
	});

const configured = defineTemplate((root) => {
	execFileSync("git", ["init", "-q", "."], { cwd: root });
	execFileSync("git", ["config", "user.email", "t@t"], { cwd: root });
	execFileSync("git", ["config", "user.name", "t"], { cwd: root });
	writeCheckerDelegates(root, ["biome-staged.js"]);
	fs.writeFileSync(path.join(root, ".gitignore"), "");
	execFileSync("git", ["add", "--", ".gitignore", ...copyBiomeConfig(root)], {
		cwd: root,
	});
	execFileSync("git", ["commit", "-qm", "config"], { cwd: root });
});

export function fixture(files: Record<string, string>): string {
	const root = configured.instantiate(
		fs.mkdtempSync(path.join(os.tmpdir(), "staged-gate-")),
	);
	temps.push(root);
	stage(root, files);
	return root;
}

export function stage(root: string, files: Record<string, string>): void {
	for (const [rel, body] of Object.entries(files)) {
		const abs = path.join(root, rel);
		fs.mkdirSync(path.dirname(abs), { recursive: true });
		fs.writeFileSync(abs, body);
		execFileSync("git", ["add", "--", rel], { cwd: root });
	}
}

export function run(
	cwd: string,
	command: string,
	env: Record<string, string> = {},
): { code: number; output: string } {
	try {
		const stdout = execFileSync("sh", ["-c", command], {
			cwd,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
			env: {
				...process.env,
				PATH: `${path.join(ROOT, "node_modules", ".bin")}:${process.env.PATH}`,
				WFC_MEMINFO: writeMeminfo(1_000_000),
				...env,
			},
		});
		return { code: 0, output: stdout };
	} catch (e) {
		const err = e as { status?: number; stdout?: string; stderr?: string };
		return {
			code: err.status ?? 1,
			output: `${err.stdout ?? ""}${err.stderr ?? ""}`,
		};
	}
}

export const BADLY_FORMATTED = "export function f() {\n  return 'x';\n}\n";
export const WELL_FORMATTED = 'export function f() {\n\treturn "x";\n}\n';
