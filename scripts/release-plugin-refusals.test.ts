// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	git,
	landed,
	manifests,
	run,
	write,
} from "./lib/release-plugin-testkit.ts";

describe("what release-plugin refuses", () => {
	it("refuses a HEAD origin/main does not hold, tagging nothing (#2408)", () => {
		landed();
		write("later.txt", "queued on landing\n");
		git("add", "--all");
		git("commit", "-qm", "unlanded");
		const r = run({}, { onMain: false });
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("HEAD is not on origin/main");
		expect(git("tag", "--list")).toBe("");
	});

	it("refuses while migrations/hold.txt stands at HEAD, quoting it and tagging nothing (#4252)", () => {
		write("migrations/hold.txt", "Held until the rollout ships.\n");
		git("add", "--all");
		git("commit", "-qm", "hold");
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("releases are held by migrations/hold.txt");
		expect(r.stderr).toContain("Held until the rollout ships.");
		expect(git("tag", "--list")).toBe("");
	});

	it("refuses a commit from before the hold while origin/main carries it (#4252)", () => {
		write("migrations/hold.txt", "Held until the rollout ships.\n");
		git("add", "--all");
		git("commit", "-qm", "hold");
		landed();
		git("checkout", "-q", "--detach", "HEAD~1");
		const r = run({}, { onMain: false });
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("releases are held by migrations/hold.txt");
		expect(git("tag", "--list")).toBe("");
	});

	it("refuses a version already tagged, naming the tag", () => {
		expect(run().status).toBe(0);
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/tag v2\.3\.4 already exists/);
	});

	it("refuses where the marketplace pins another ref, naming both refs and tagging nothing", () => {
		manifests("2.3.5", "v2.3.4");
		git("commit", "-qam", "bump without the pin");
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/pins p to v2\.3\.4, not v2\.3\.5/);
		expect(git("tag", "--list")).toBe("");
	});

	it("refuses a dirty working tree, tagging nothing", () => {
		write(".claude/skills/s/SKILL.md", "an uncommitted edit\n");
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/working tree is dirty/);
		expect(git("tag", "--list")).toBe("");
	});
});
