// @vitest-environment node
// full-sweep-only: #6064

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeCommitDeny } from "./lib/count-guard-fires-cli-testkit.ts";
import {
	corpus,
	ROOT,
	run,
	setUpFireCorpus,
} from "./lib/count-guard-fires-testkit.ts";

describe("the CLI, run as a command", () => {
	setUpFireCorpus();

	describe("in an adopter whose hooks come from the plugin", () => {
		let host: string;
		beforeEach(() => {
			host = fs.mkdtempSync(path.join(os.tmpdir(), "guard-fires-host-"));
			fs.mkdirSync(path.join(host, ".claude"));
			fs.writeFileSync(
				path.join(host, ".claude", "settings.json"),
				JSON.stringify({
					hooks: {
						PreToolUse: [
							{
								matcher: "Bash",
								hooks: [
									{
										command: '"$CLAUDE_PROJECT_DIR"/scripts/guard-brand-new.sh',
									},
								],
							},
						],
					},
				}),
			);
		});
		afterEach(() => {
			fs.rmSync(host, { recursive: true, force: true });
		});

		it("counts a hook registered only in hooks.json", () => {
			writeCommitDeny();
			const { out, code } = run(["--dir", corpus], host);
			expect(code).toBe(0);
			expect(out).toContain("1         1  2026-08-17  guard-dispatch.js");
		});

		it("reads no core needle as stale, the core-only hooks included, unlike a stale host key (#5999)", () => {
			const { err, code } = run(["--dir", corpus], host);
			expect(code).toBe(0);
			expect(err).not.toContain(
				`has an entry in ${path.join(ROOT, "scripts", "guard-fire-needles.json")}`,
			);
		});

		it("names the file an unkeyed hook is registered in", () => {
			const { err, code } = run(["--dir", corpus], host);
			expect(code).toBe(0);
			expect(err).toContain(
				`guard-brand-new.sh is registered in ${path.join(host, ".claude", "settings.json")} with no entry`,
			);
		});

		describe("with a needles file of its own", () => {
			const hostNeedles = () =>
				path.join(host, ".claude", "guard-fire-needles.json");
			const writeHostNeedles = (body: Record<string, unknown>) =>
				fs.writeFileSync(hostNeedles(), JSON.stringify(body));
			const pageRead = {
				needles: [
					{
						id: "page-read",
						kind: "warn",
						text: "agents read the markdown source, never its page",
					},
				],
			};
			beforeEach(() => {
				fs.writeFileSync(
					path.join(host, ".claude", "settings.json"),
					JSON.stringify({
						hooks: {
							PreToolUse: [
								{
									matcher: "Read",
									hooks: [
										{
											command:
												'"$CLAUDE_PROJECT_DIR"/scripts/guard-page-read.sh',
										},
									],
								},
							],
						},
					}),
				);
			});

			it("counts a guard keyed only there, merged with the core's", () => {
				writeHostNeedles({ guards: { "guard-page-read.sh": pageRead } });
				writeCommitDeny();
				const { out, err, code } = run(["--dir", corpus], host);
				expect(code).toBe(0);
				expect(err).not.toContain("guard-page-read.sh is registered");
				const never = out.slice(out.indexOf("NEVER FIRED"));
				expect(never.slice(0, never.indexOf("SILENT BY DESIGN"))).toContain(
					"guard-page-read.sh",
				);
				expect(out).toContain("1         1  2026-08-17  guard-dispatch.js");
			});

			it("tells an unkeyed host-only guard to go in the host file", () => {
				const { err, code } = run(["--dir", corpus], host);
				expect(code).toBe(0);
				expect(err).toContain(
					`guard-page-read.sh is registered in ${path.join(host, ".claude", "settings.json")} with no entry in ${hostNeedles()}`,
				);
			});

			it("reports a host key nothing registers as stale", () => {
				writeHostNeedles({
					guards: { "guard-page-read.sh": pageRead, "guard-gone.sh": pageRead },
				});
				const { err, code } = run(["--dir", corpus], host);
				expect(code).toBe(0);
				expect(err).toContain(
					`guard-gone.sh has an entry in ${hostNeedles()} but no hook file here registers it`,
				);
				expect(err).toContain("Remove the entry, or register the hook.");
			});

			it("refuses a key the core already owns, naming it", () => {
				writeHostNeedles({
					guards: {
						"guard-page-read.sh": pageRead,
						"guard-dispatch.js": pageRead,
					},
				});
				const { out, err, code } = run(["--dir", corpus], host);
				expect(code).toBe(2);
				expect(err).toContain("guard-dispatch.js is keyed in both");
				expect(err).toContain("so remove it from the host file");
				expect(out).not.toContain("FIRED");
			});

			it("refuses anything but guards, naming the extra key and saying to remove it, rather than dropping it unread", () => {
				writeHostNeedles({ guards: {}, candidates: {} });
				const { err, code } = run(["--dir", corpus], host);
				expect(code).toBe(2);
				expect(err).toContain("carries candidates");
				expect(err).toContain("so remove the rest.");
			});

			it("refuses a guards that is not an object, rather than merging it", () => {
				writeHostNeedles({ guards: ["guard-page-read.sh"] });
				const { err, code } = run(["--dir", corpus], host);
				expect(code).toBe(2);
				expect(err).toContain("carries a `guards` that is not an object");
			});

			it("reads an absent host file as no host needles, silently", () => {
				expect(fs.existsSync(hostNeedles())).toBe(false);
				writeCommitDeny();
				const { out, err, code } = run(["--dir", corpus], host);
				expect(code).toBe(0);
				expect(err).not.toContain("guard-fire-needles.json is absent");
				expect(out).toContain("1         1  2026-08-17  guard-dispatch.js");
			});
		});

		it("still counts the plugin's hooks where the host has no settings at all", () => {
			fs.rmSync(path.join(host, ".claude", "settings.json"));
			writeCommitDeny();
			const { out, err, code } = run(["--dir", corpus], host);
			expect(code).toBe(0);
			expect(err).toContain(
				`${path.join(host, ".claude", "settings.json")} is absent`,
			);
			expect(out).toContain("guard-dispatch.js");
		});
	});
});
