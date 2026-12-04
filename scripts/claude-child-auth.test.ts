// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	ADMITTED_AUTH,
	REFUSED_AUTH,
	writeSeatHelper,
} from "./lib/auth-status-fake.ts";
import {
	buildOverflowJobEnv,
	childDirFixture,
	hasLaunched,
	OVERFLOW_REFUSAL,
	run,
	seat,
} from "./lib/claude-child-testkit.ts";

childDirFixture();

describe("the launch's auth (#2236)", () => {
	it.each(REFUSED_AUTH)("refuses under %s, launching nothing", (name, env) => {
		const r = run(["usage", "--config-dir", seat], env);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(`${name} is set`);
		expect(r.stderr).toContain("#2236");
		expect(hasLaunched()).toBe(false);
	});

	it("refuses an apiKeyHelper in the seat's settings", () => {
		writeSeatHelper(seat);
		const r = run(["usage", "--config-dir", seat]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("apiKeyHelper");
		expect(hasLaunched()).toBe(false);
	});

	it("refuses /usage on an overflow job's seat with no login, naming the seat (#6831)", () => {
		const r = run(["usage", "--config-dir", seat], buildOverflowJobEnv());
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(OVERFLOW_REFUSAL);
		expect(r.stderr).toContain("plan bars");
		expect(hasLaunched()).toBe(false);
	});

	it.each(ADMITTED_AUTH)("launches on %s", (_name, env) => {
		expect(run(["usage", "--config-dir", seat], env).status).toBe(0);
		expect(hasLaunched()).toBe(true);
	});
});
