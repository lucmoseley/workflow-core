// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const { walkCommand } = require("./walk-command.js");
const { resolveScriptPaths } = require("./script-path.js");
const { keptSpawn } = require("./kept-spawn.js");

describe("walkCommand (#5286)", () => {
	it("names the core's own script in a source checkout", () => {
		expect(
			walkCommand({ WFC_SCRIPT_ROOT: path.resolve(__dirname, "..", "..") }),
		).toBe("node scripts/upgrade.js");
	});

	it("routes an install through the adopter's resolve-core.js runner", () => {
		const install = fs.mkdtempSync(path.join(os.tmpdir(), "wfc-walk-cmd-"));
		try {
			expect(walkCommand({ WFC_SCRIPT_ROOT: install })).toBe(
				"node scripts/lib/resolve-core.js scripts/upgrade.js",
			);
		} finally {
			fs.rmSync(install, { recursive: true, force: true });
		}
	});

	it("runs as printed once a guard's context respells it (#6028)", () => {
		const install = fs.mkdtempSync(path.join(os.tmpdir(), "wfc-walk-run-"));
		try {
			fs.mkdirSync(path.join(install, "scripts", "lib"), { recursive: true });
			fs.copyFileSync(
				path.join(__dirname, "resolve-core.js"),
				path.join(install, "scripts", "lib", "resolve-core.js"),
			);
			fs.writeFileSync(
				path.join(install, "scripts", "upgrade.js"),
				'process.stdout.write("walked");\n',
			);
			const env = { ...process.env, WFC_SCRIPT_ROOT: install };
			const printed = resolveScriptPaths(walkCommand(env), env);
			expect(printed).toMatch(/ scripts\/upgrade\.js$/);
			const r = keptSpawn("boundary").spawnSync("sh", ["-c", printed], {
				cwd: install,
				env: { ...env, WORKFLOW_CORE_DIR: install },
				encoding: "utf8",
			});
			expect(r.stderr).toBe("");
			expect(r.stdout).toBe("walked");
		} finally {
			fs.rmSync(install, { recursive: true, force: true });
		}
	});
});
