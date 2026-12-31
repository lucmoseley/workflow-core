// @vitest-environment node
import { describe, expect, it } from "vitest";
import { dispatchFixture } from "./lib/dispatch-sessions-testkit.ts";
import { stubGhScript } from "./lib/gh-stub.ts";

const fx = dispatchFixture();
const {
	stubClaude,

	launchArgv,

	readLaunches,
	runCore,
} = fx;

const ghAnswering = (script: string) =>
	stubGhScript(fx.dir, `#!/bin/sh\n${script}\n`).env;

describe("a design-pass ticket's session (#8183)", () => {
	const Impeccable =
		'--settings {"enabledPlugins":{"impeccable@impeccable":true}}';

	it("starts with impeccable on where the ticket carries design-pass, and only there", async () => {
		stubClaude({});
		const env = ghAnswering(
			`case "$3" in 341) echo '{"labels":[{"name":"takes:implement"},{"name":"design-pass"}]}';; *) echo '{"labels":[{"name":"takes:implement"}]}';; esac`,
		);

		const r = await runCore(["/implement 341", "/implement 342"], env);

		expect(r.code, r.stderr).toBe(0);
		const bg = readLaunches();
		expect(bg).toHaveLength(2);
		expect(bg.find((l) => l.endsWith("/implement 341"))).toContain(Impeccable);
		expect(bg.find((l) => l.endsWith("/implement 342"))).not.toContain(
			"--settings",
		);
	});

	it("leaves impeccable off for a ticket whose prompt only cites a design-pass one", async () => {
		stubClaude({});
		const env = ghAnswering(
			`case "$3" in 341) echo '{"labels":[{"name":"design-pass"}]}';; *) echo '{"labels":[]}';; esac`,
		);

		const r = await runCore(["/implement 342 — the build #341 critiqued"], env);

		expect(r.code, r.stderr).toBe(0);
		expect(launchArgv()).not.toContain("--settings");
	});

	it("launches without impeccable where the labels cannot be read, saying so", async () => {
		stubClaude({});
		const env = ghAnswering("echo 'HTTP 502' >&2; exit 1");

		const r = await runCore(["/implement 341"], env);

		expect(r.code, r.stderr).toBe(0);
		expect(r.stderr).toContain(
			"note: #341's labels could not be read (HTTP 502), so a design-pass label on it would not start impeccable.",
		);
		expect(launchArgv()).not.toContain("--settings");
	});
});

describe("a copy-draft ticket's session (#8723)", () => {
	const copyOn341 = `case "$3" in 341) echo '{"labels":[{"name":"copy-draft"}]}';; *) echo '{"labels":[]}';; esac`;

	it("passes no build model for the labelled ticket, only for that one", async () => {
		stubClaude({});
		const env = ghAnswering(copyOn341);

		const r = await runCore(
			["/implement 341", "/implement 342 — after #341"],
			env,
		);

		expect(r.code, r.stderr).toBe(0);
		const bg = readLaunches();
		expect(bg).toHaveLength(2);
		expect(bg.find((l) => l.endsWith("/implement 341"))).not.toContain(
			"--model",
		);
		expect(bg.find((l) => l.endsWith("after #341"))).toContain("--model");
	});

	it("keeps the build model where the labels cannot be read, saying so", async () => {
		stubClaude({});
		const env = ghAnswering("echo 'HTTP 502' >&2; exit 1");

		const r = await runCore(["/implement 341"], env);

		expect(r.code, r.stderr).toBe(0);
		expect(r.stderr).toContain(
			"so a copy-draft label on it would not start the session on Opus.",
		);
		expect(launchArgv()).toContain("--model");
	});
});
