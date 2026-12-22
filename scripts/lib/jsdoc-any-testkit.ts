import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, vi } from "vitest";
import { inProcess, type spawned } from "./check-in-process-testkit.ts";
import { defineTemplate, identityRepoTemplate } from "./git-fixture.ts";

export const SCRIPT = path.resolve(__dirname, "../check-jsdoc-any.mts");

export let root: string;

export let hooks: string;

export const git = (...args: string[]) =>
	execFileSync("git", args, { cwd: root, stdio: "pipe" });

export const put = (rel: string, body: string) => {
	const at = path.join(root, rel);
	fs.mkdirSync(path.dirname(at), { recursive: true });
	fs.writeFileSync(at, body);
};

export const commitAll = () => {
	git("add", "-A");
	git("commit", "-qm", "seed");
};

export const buildOutcome = (r: ReturnType<typeof spawned>) => ({
	status: r.exit ?? -1,
	out: `${r.stdout}${r.stderr}`,
});

export const runIn = async (args: string[]) =>
	buildOutcome(await inProcess(SCRIPT, args, root));

export const gate = () => runIn(["--against", "HEAD"]);

export const buildFunction = (doc: string, name = "f") =>
	`/** ${doc} */\nfunction ${name}(a) {\n\treturn a;\n}\nmodule.exports = { ${name} };\n`;

export const TSCONFIG = `{
	// Comments and a trailing comma, as tsc accepts.
	"include": ["scripts/**/*.js", ".claude/skills/*/scripts/*.js",],
}
`;

const repoTemplate = defineTemplate(identityRepoTemplate);

beforeEach(() => {
	vi.stubEnv("GITHUB_ACTIONS", "");
	root = repoTemplate.instantiate(
		fs.mkdtempSync(path.join(os.tmpdir(), "jsdoc-any-")),
	);
	hooks = fs.mkdtempSync(path.join(os.tmpdir(), "jsdoc-any-hooks-"));
	git("config", "core.hooksPath", hooks);
	put("tsconfig.json", TSCONFIG);
	put("scripts/seed.js", buildFunction("@param {string} a"));
	commitAll();
});

afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
	fs.rmSync(hooks, { recursive: true, force: true });
});
