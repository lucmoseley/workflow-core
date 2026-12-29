import fs from "node:fs";
import path from "node:path";
import { HOST_SETTINGS, SELF_PLUGIN_HOOKS } from "./core-hooks.js";
import { dataOrThrow, readJson } from "./file-read.js";
import { isUnder } from "./is-under.mts";
import { asObject, objectsIn } from "./json-shape.mts";
import { requiredGroup } from "./regex-group.mts";

export const guardCodeDirIn = (sandbox: string) =>
	path.join(sandbox, "guard-code");

export const firedDirIn = (sandbox: string) => path.join(sandbox, "fired");

export const buildArmGuardEnv = (sandbox: string) => ({
	WFC_GUARD_CODE_DIR: guardCodeDirIn(sandbox),
	WFC_ARM_FIRED_DIR: firedDirIn(sandbox),
});

const PINNED_ENTRY = /run-pinned-guards\.js\s+(\S+)/g;
const VARIABLE = /\$\{(\w+)(?::-([^}]*))?\}|\$(\w+)/g;

const expand = (word: string, env: NodeJS.ProcessEnv): string =>
	word
		.replaceAll('"', "")
		.replace(
			VARIABLE,
			(_, braced?: string, fallback?: string, bare?: string) =>
				env[braced ?? bare ?? ""] || expand(fallback ?? "", env),
		);

function hookCommandsIn(file: string): string[] {
	const hooks = asObject(asObject(dataOrThrow(readJson(file)))?.hooks) ?? {};
	return Object.values(hooks)
		.flatMap((groups) => (Array.isArray(groups) ? objectsIn(groups) : []))
		.flatMap((g) => (Array.isArray(g.hooks) ? objectsIn(g.hooks) : []))
		.flatMap((h) => (typeof h.command === "string" ? [h.command] : []));
}

interface ArmSandbox {
	sandbox: string;
	repo: string;
	env: NodeJS.ProcessEnv;
}

export function guardCodeRefusal({
	sandbox,
	repo,
	env,
}: ArmSandbox): string | null {
	const root = fs.realpathSync(sandbox);
	const entries = [HOST_SETTINGS, SELF_PLUGIN_HOOKS]
		.flatMap((rel) => hookCommandsIn(path.join(repo, rel)))
		.flatMap((command) => [...command.matchAll(PINNED_ENTRY)])
		.map((m) => expand(requiredGroup(m, 1, PINNED_ENTRY), env));
	for (const entry of new Set(entries)) {
		if (!fs.existsSync(entry))
			return `the sandbox's hooks run guard code at ${entry}, which is not there, so every call would be refused`;
		const real = fs.realpathSync(entry);
		if (!isUnder(real, [root], path.sep))
			return `the sandbox's hooks run guard code outside the sandbox, at ${entry} (${real}), so a guard removed from this arm would still act`;
	}
	return null;
}
