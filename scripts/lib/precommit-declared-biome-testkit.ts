import fs from "node:fs";
import path from "node:path";
import { BIOME_STAGED_COMMAND } from "./biome-allowlist.js";
import {
	fixture,
	GATES,
	pluginCopy,
	run,
} from "./precommit-declared-testkit.ts";

let unclassifiedRoot: string | undefined;

function buildUnclassifiedRoot(): string {
	const dir = pluginCopy("declared-commands-unclassified-");
	fs.rmSync(path.join(dir, "scripts/lib/infer-commands.js"));
	fs.writeFileSync(
		path.join(dir, "scripts/biome-staged.js"),
		'require("node:fs").writeFileSync("RAN-check_staged", "");\n',
	);
	return dir;
}

export const MARKER_STUB =
	'#!/bin/sh\ntouch RAN-check_staged\ncase " $* " in *" --write "*) echo rewritten > app/x.ts ;; esac\n';

export function biomeFixture(
	checkStaged: string,
	pkg: object = {},
	{ unclassified = false } = {},
): { root: string; run: () => ReturnType<typeof run> } {
	const root = fixture({ commands: { check_staged: checkStaged } });
	fs.mkdirSync(path.join(root, "scripts"));
	fs.writeFileSync(path.join(root, "bin/biome"), MARKER_STUB, { mode: 0o755 });
	fs.writeFileSync(path.join(root, "package.json"), JSON.stringify(pkg));
	if (unclassified) unclassifiedRoot ??= buildUnclassifiedRoot();
	const extra = unclassified ? { WFC_PLUGIN_ROOT: unclassifiedRoot } : {};
	return { root, run: () => run(root, GATES.check_staged, undefined, extra) };
}

export const buildDeclaresBiome = (script: string) => ({
	scripts: { "check:staged": script },
	devDependencies: { "@biomejs/biome": "2.0.0" },
});

export const MAPPED = `${BIOME_STAGED_COMMAND} --no-errors-on-unmatched`;
