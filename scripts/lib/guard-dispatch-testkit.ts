import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, vi } from "vitest";
import { seenFrom } from "./core-path-testkit.ts";
import {
	defineTemplate,
	emptyRepoTemplate,
	type TemplateHandle,
} from "./git-fixture.ts";
import { guardDirs, nodeGuardOutput } from "./pretool-guard-testkit.ts";
import { readRuleText } from "./rule-text.js";

export let dir: string;
export let config: string;

// code-edges loads: ./guard-cores.json
// code-edges loads: ./guard-core-load.js
// code-edges loads: ./guard-cores.js
export const ENTRY = path.join(__dirname, "..", "guard-dispatch.js");

const linkScripts = () =>
	fs.symlinkSync(path.resolve(__dirname, ".."), path.join(dir, "scripts"));

// #6073
const pinCoreRoot = () => {
	const core = path.join(dir, "c");
	fs.symlinkSync(path.resolve(__dirname, "..", ".."), core);
	vi.stubEnv("WFC_SCRIPT_ROOT", core);
};

beforeEach(() => {
	({ dir, config } = guardDirs("dispatch-entry-"));
	dir = fs.realpathSync(dir);
	linkScripts();
	pinCoreRoot();
});

export const emptyRepo = defineTemplate(emptyRepoTemplate);

export const repoAtDir = (template: TemplateHandle) => {
	template.instantiate(dir);
	fs.mkdirSync(config, { recursive: true });
	if (!fs.existsSync(path.join(dir, "scripts"))) linkScripts();
};

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

export type Payload = Record<string, unknown>;

export const seenRule = (id: string, cwd = dir) =>
	seenFrom(cwd, () => readRuleText(id));

export const emission = (
	payload: Payload,
	env: NodeJS.ProcessEnv = {},
	{ project = dir, cwd = project }: { project?: string; cwd?: string } = {},
) => nodeGuardOutput(ENTRY, payload, { project, config, cwd, env });

export const buildBash = (input: Payload, session = "s1"): Payload => ({
	session_id: session,
	hook_event_name: "PreToolUse",
	tool_name: "Bash",
	tool_input: input,
});
