// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	AGENTS_FUNCTION,
	BASHRC,
	newRepoSuite,
	sandbox,
	statusOf,
	TIDES_BLOCK,
} from "./new-repo-testkit.ts";

newRepoSuite();

describe("new-repo.js and the ~/.bashrc launch block", () => {
	it.each([
		["an alias", `${BASHRC}alias td2='ls'\n`, "td2 is taken (alias)"],
		["a function", `${BASHRC}td3() { :; }\n`, "td3 is taken (function)"],
		[
			"a file on PATH",
			`${BASHRC}export PATH="$HOME/bin:$PATH"\n`,
			"td1 is taken (file)",
		],
	])(
		"refuses, exit 2, a prefix whose alias would shadow %s, and creates nothing",
		(_, bashrc, clash) => {
			const s = sandbox({ bashrc });
			fs.mkdirSync(path.join(s.home, "bin"));
			fs.writeFileSync(path.join(s.home, "bin/td1"), "#!/bin/sh\n", {
				mode: 0o755,
			});
			const r = s.run();
			expect(r.status, r.stdout).toBe(2);
			expect(r.stdout).toContain(
				`preflight      STOPPED — the prefix "td" clashes: ${clash}`,
			);
			expect(r.stdout).toContain("Manual step: pick another prefix");
			expect(s.readState()).toBeNull();
			expect(fs.existsSync(s.clone)).toBe(false);
			expect(fs.readFileSync(s.rc, "utf8")).toBe(bashrc);
			expect(s.readBackups()).toEqual([]);
		},
	);

	it("checks the numbered aliases only, never the bare prefix", () => {
		const s = sandbox({ bashrc: `${BASHRC}alias td='ls'\n` });
		const r = s.run("--dry-run");
		expect(r.status, r.stdout).toBe(0);
		expect(statusOf(r.stdout, "bashrc")).toBe("would");
	});

	it("appends the block alone where ~/.bashrc already defines _wfc_agents", () => {
		const s = sandbox({ bashrc: `${BASHRC}${AGENTS_FUNCTION}\n` });
		const r = s.run("--dry-run");
		expect(r.status, r.stdout).toBe(0);
		expect(r.stdout).toContain(TIDES_BLOCK.replace(/^/gm, "  "));
		expect(r.stdout).not.toContain("_wfc_agents() {");
	});

	it("refuses, exit 2, where ~/.bashrc already fails bash -n, and creates nothing", () => {
		const s = sandbox({ bashrc: `${BASHRC}if true; then\n` });
		const r = s.run();
		expect(r.status, r.stdout).toBe(2);
		expect(r.stdout).toContain(
			`preflight      STOPPED — ${s.rc} fails \`bash -n\``,
		);
		expect(r.stdout).toContain(
			`Manual step: fix ${s.rc} until \`bash -n ~/.bashrc\` passes`,
		);
		expect(s.readState()).toBeNull();
		expect(s.readBackups()).toEqual([]);
	});

	it("refuses, exit 2, a block whose opening marker is never closed, naming the file and line and offering the end marker as the way out", () => {
		const bashrc = `${BASHRC}# --- tides, one alias per plan ---\nalias td1='ls'\n`;
		const s = sandbox({ bashrc });
		const r = s.run();
		expect(r.status, r.stdout).toBe(2);
		expect(r.stdout).toContain(
			`STOPPED — ${s.rc} opens the tides block at line ${BASHRC.split("\n").length} and never closes it`,
		);
		expect(r.stdout).toContain(
			"Manual step: add `# --- end tides block ---` below that block's last alias, or delete its opening line",
		);
		expect(s.readState()).toBeNull();
	});

	it("backs ~/.bashrc up before writing, and restores it and stops, exit 2, when bash -n fails after, quoting the complaint of bash -n and naming the backup", () => {
		const s = sandbox({ failBashN: true });
		const r = s.run();
		expect(r.status, r.stdout).toBe(2);
		expect(statusOf(r.stdout, "bashrc")).toBe("STOPPED");
		expect(r.stdout).toContain("syntax error near unexpected token");
		const [backup] = s.readBackups();
		expect(s.readBackups()).toHaveLength(1);
		expect(r.stdout).toContain(`is restored from ${path.join(s.home, backup)}`);
		expect(r.stdout).toContain(
			`Manual step: read \`bash -n\`'s complaint above and settle ${s.rc} by hand`,
		);
		expect(fs.readFileSync(path.join(s.home, backup), "utf8")).toBe(BASHRC);
		expect(fs.readFileSync(s.rc, "utf8")).toBe(BASHRC);
		expect(fs.existsSync(path.join(s.clone, "CLAUDE.md"))).toBe(false);
	});
});
