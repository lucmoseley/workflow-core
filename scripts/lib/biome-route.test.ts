// @vitest-environment node

import { describe, expect, it } from "vitest";
import { decide } from "./biome-route.mts";
import { denyOf } from "./decision-testkit.js";
import { fakeKitContext } from "./kit-context-fake.ts";

const ctx = () =>
	fakeKitContext({
		cwd: "/repo",
		moduleOn: () => true,
		scriptPath: (name: string) => `scripts/${name}`,
	});

const denied = (command: string) => {
	const v = decide(command, ctx());
	return v === null ? undefined : denyOf(v);
};

describe("a Biome scan launched past the wait (#7313)", () => {
	it.each([
		["npx @biomejs/biome check --write a.js b.ts", "check --write a.js b.ts"],
		["npx @biomejs/biome lint a.js", "lint a.js"],
		["npx --no-install @biomejs/biome@2.6.9 check a.js", "check a.js"],
		["node_modules/.bin/biome check a.js", "check a.js"],
		["./node_modules/.bin/biome ci .", "ci ."],
		["biome check a.js", "check a.js"],
		["npm run typecheck && npx @biomejs/biome check a.js", "check a.js"],
	])("refuses %s, naming the routed command", (command, args) => {
		const text = denied(command);
		expect(text).toContain("outside `scripts/biome-run.mts`");
		expect(text).toContain(`node scripts/biome-run.mts ${args}`);
	});

	it.each([
		"npx @biomejs/biome format --write a.js",
		"npx @biomejs/biome --version",
		"npx @biomejs/biome migrate --write",
		"node scripts/biome-run.mts check a.js",
		"npm run biome -- check a.js",
		"npm run check",
		"grep biome check.txt",
		"echo biome check",
	])("lets %s through", (command) => {
		expect(denied(command)).toBeUndefined();
	});
});
