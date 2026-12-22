// @vitest-environment node
// full-sweep-only: #5528

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { decline, setPendingConsent } from "./lib/adopter-consent.js";
import { keptSpawn } from "./lib/kept-spawn.js";
import { noop } from "./lib/noop.js";
import {
	claudeStub,
	type Fixture,
	fixture,
	MARKET,
	PLUGIN,
	procFixture,
	readClaudeCalls,
	readConsentOf,
	readReportOutcome,
	readRotations,
	SCRIPT,
	sessionEnd,
	sessionEnv,
	setUpReconcileCleanup,
	writeJson,
} from "./lib/reconcile-plugin-testkit.ts";

setUpReconcileCleanup();

const pinBytes = (root: string) =>
	JSON.stringify(
		JSON.parse(
			fs.readFileSync(path.join(root, ".claude", "settings.json"), "utf8"),
		).extraKnownMarketplaces ?? null,
	);

describe("reconcile-plugin.js --session-end (#247)", () => {
	it("stops before anything else on a declined tag", () => {
		const at = fixture({ pinRef: "v2.0.0", installedVersion: "1.0.0" });
		decline(at.root, "v2.0.0", { configDir: at.configDir });
		setPendingConsent(at.root, "v2.0.0", { configDir: at.configDir });
		const got = sessionEnd(at);
		expect(got.text).toBe("");
		expect(readClaudeCalls(at)).toEqual([]);
		expect(readConsentOf(at, "v2.0.0")).not.toBeNull();
	});

	it("makes no claude call at all where no consent is pending", () => {
		const at = fixture({ pinRef: "v2.0.0", installedVersion: "1.0.0" });
		const got = sessionEnd(at);
		expect(got.text).toBe("");
		expect(got.stderr).toBe("");
		expect(readClaudeCalls(at)).toEqual([]);
		expect(readReportOutcome(at)).toBeNull();
	});

	it("says nothing at all for an adopter carrying no pin", () => {
		const at = fixture({ pinRef: "v2.0.0", installedVersion: "1.0.0" });
		writeJson(path.join(at.root, ".claude", "settings.json"), {});
		expect(sessionEnd(at).text).toBe("");
		expect(readReportOutcome(at)).toBeNull();
	});

	it("defers on a live neighbour, naming it, and leaves the consent standing", () => {
		const at = fixture({ pinRef: "v2.0.0", installedVersion: "1.0.0" });
		setPendingConsent(at.root, "v2.0.0", { configDir: at.configDir });
		const procs = procFixture(at, [
			{ pid: "4242", args: "claude", configDir: at.configDir },
		]);
		const got = sessionEnd(at, procs);
		expect(got.text).toContain("deferring the v2.0.0 materialise");
		expect(got.text).toContain("(pid 4242)");
		expect(got.text).toContain("next session's exit");
		expect(readRotations(at)).toEqual([]);
		expect(readConsentOf(at, "v2.0.0")).not.toBeNull();
		expect(readReportOutcome(at)).toBe("OK");
	});

	it("emits the contention report before the rotation it describes, and rotates anyway", () => {
		const at = fixture({
			pinRef: "v2.0.0",
			installedVersion: "1.0.0",
			supplyRef: "v1.5.0",
		});
		setPendingConsent(at.root, "v2.0.0", { configDir: at.configDir });
		const out = path.join(at.tmp, "stdout.log");
		const fd = fs.openSync(out, "a");
		try {
			keptSpawn("fd").execFileSync(
				process.execPath,
				[SCRIPT, "--session-end"],
				{
					stdio: ["ignore", fd, "pipe"],
					env: sessionEnv(at, { WFC_CLAUDE_BIN: claudeStub(at, { log: out }) }),
				},
			);
		} finally {
			fs.closeSync(fd);
		}
		const events = fs.readFileSync(out, "utf8").trim().split("\n");
		expect(events[0]).toContain("v1.5.0");
		expect(events[0]).toContain("Rotating anyway");
		expect(events[1]).toContain(
			"plugin marketplace add https://example.invalid/wc.git#v2.0.0",
		);
		expect(events.join("\n")).toContain("materialised v2.0.0");
	});

	it("threads the config dir, the root and the pinned url#ref through the materialise, and clears the consent", () => {
		const at = fixture({ pinRef: "v2.0.0", installedVersion: "1.0.0" });
		setPendingConsent(at.root, "v2.0.0", { configDir: at.configDir });
		const got = sessionEnd(at);
		const [add, install] = readRotations(at);
		expect(add).toBe(
			`${at.root} :: ${at.configDir} :: plugin marketplace add https://example.invalid/wc.git#v2.0.0 --scope project`,
		);
		expect(install).toContain(`plugin install ${PLUGIN}@${MARKET} -y`);
		expect(readConsentOf(at, "v2.0.0")).toBeNull();
		expect(got.text).toContain("materialised v2.0.0");
		expect(got.text).toContain(`the next session in ${at.root} runs v2.0.0`);
		expect(readReportOutcome(at)).toBe("OK");
	});

	it("runs the three calls in order, then measures the core's context cost (#679)", () => {
		const at = fixture({ pinRef: "v2.0.0", installedVersion: "1.0.0" });
		setPendingConsent(at.root, "v2.0.0", { configDir: at.configDir });
		sessionEnd(at);
		const ran = readClaudeCalls(at);
		expect(ran).toHaveLength(4);
		expect(ran[0]).toContain(
			"plugin marketplace add https://example.invalid/wc.git#v2.0.0 --scope project",
		);
		expect(ran[1]).toContain(`plugin install ${PLUGIN}@${MARKET} -y`);
		expect(ran[2]).toContain(`plugin update ${PLUGIN}@${MARKET}`);
		expect(ran[3]).toContain(`plugin details ${PLUGIN}@${MARKET}`);
		for (const line of ran) expect(line.split(" :: ")[1]).toBe(at.configDir);
	});

	it("leaves the consent standing while the walk defers on a dirty tree, and clears it once the tree is clean (#249)", () => {
		const at = fixture({ pinRef: "v1.0.0", installedVersion: "1.0.0" });
		setPendingConsent(at.root, "v1.0.0", { configDir: at.configDir });
		fs.writeFileSync(path.join(at.root, "scratch.txt"), "not committed");

		const dirty = sessionEnd(at);
		expect(dirty.text).toMatch(/not clean/);
		expect(dirty.text).toMatch(/consent stands/);
		expect(readConsentOf(at, "v1.0.0")).not.toBeNull();

		fs.rmSync(path.join(at.root, "scratch.txt"));
		const clean = sessionEnd(at);
		expect(clean.text).toContain("the next session in");
		expect(readRotations(at)).toEqual([]);
		expect(readConsentOf(at, "v1.0.0")).toBeNull();
	});

	it("leaves the consent in place when the materialise fails", () => {
		const at = fixture({ pinRef: "v2.0.0", installedVersion: "1.0.0" });
		setPendingConsent(at.root, "v2.0.0", { configDir: at.configDir });
		const got = sessionEnd(at, {
			WFC_CLAUDE_BIN: claudeStub(at, {
				fail: { on: "marketplace add", said: "no such ref" },
			}),
		});
		expect(got.text).toContain("materialising v2.0.0 FAILED — no such ref");
		expect(got.text).toContain("Finish by hand:");
		expect(readConsentOf(at, "v2.0.0")).not.toBeNull();
		expect(readReportOutcome(at)).toBe("WARN");
	});

	it("leaves the consent in place when only the update fails", () => {
		const at = fixture({ pinRef: "v2.0.0", installedVersion: "1.0.0" });
		setPendingConsent(at.root, "v2.0.0", { configDir: at.configDir });
		const got = sessionEnd(at, {
			WFC_CLAUDE_BIN: claudeStub(at, {
				fail: { on: "plugin update", said: "network down" },
			}),
		});
		expect(got.text).toContain("the update after it FAILED — network down");
		expect(readConsentOf(at, "v2.0.0")).not.toBeNull();
		expect(readReportOutcome(at)).toBe("WARN");
	});

	it("leaves the pin byte-identical on every path", () => {
		for (const fail of [
			undefined,
			{ on: "plugin update", said: "x" },
			{ on: "marketplace add", said: "y" },
		]) {
			const at = fixture({ pinRef: "v2.0.0", installedVersion: "1.0.0" });
			setPendingConsent(at.root, "v2.0.0", { configDir: at.configDir });
			const before = pinBytes(at.root);
			sessionEnd(at, { WFC_CLAUDE_BIN: claudeStub(at, { fail }) });
			expect(pinBytes(at.root)).toEqual(before);
		}
		const stoppers: [RegExp, (at: Fixture) => void][] = [
			[/^$/, (at) => decline(at.root, "v3.0.0", { configDir: at.configDir })],
			[/^$/, noop],
			[
				/^$/,
				(at) => writeJson(path.join(at.root, ".claude", "settings.json"), {}),
			],
			[
				/names no url/,
				(at) => {
					setPendingConsent(at.root, "v3.0.0", { configDir: at.configDir });
					writeJson(path.join(at.root, ".claude", "settings.json"), {
						enabledPlugins: { [`${PLUGIN}@${MARKET}`]: true },
						extraKnownMarketplaces: {
							[MARKET]: { source: { source: "url", ref: "v3.0.0" } },
						},
					});
				},
			],
		];
		for (const [said, arrange] of stoppers) {
			const at = fixture({ pinRef: "v3.0.0", installedVersion: "1.0.0" });
			arrange(at);
			const before = pinBytes(at.root);
			expect(sessionEnd(at).text.trim()).toMatch(said);
			expect(readRotations(at)).toEqual([]);
			expect(pinBytes(at.root)).toEqual(before);
		}

		const busy = fixture({ pinRef: "v3.0.0", installedVersion: "1.0.0" });
		setPendingConsent(busy.root, "v3.0.0", { configDir: busy.configDir });
		const beforeBusy = pinBytes(busy.root);
		const procs = procFixture(busy, [
			{ pid: "7", args: "claude", configDir: busy.configDir },
			{ pid: "8", args: "claude", configDir: busy.configDir },
		]);
		expect(sessionEnd(busy, procs).text).toContain("(pid 7, 8)");
		expect(pinBytes(busy.root)).toEqual(beforeBusy);
	});
});
