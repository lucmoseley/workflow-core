// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	ADMITTED_AUTH,
	REFUSED_AUTH,
	writeSeatHelper,
} from "./lib/auth-status-fake.ts";
import { dispatchFixture } from "./lib/dispatch-sessions-testkit.ts";

const fx = dispatchFixture();
const {
	stubClaude,

	readArgvLines,

	runCore,
	run,
} = fx;

describe("the seat kind (#2605)", () => {
	const seatFile = (text: string) => {
		fs.mkdirSync(path.join(fx.dir, ".claude"), { recursive: true });
		fs.writeFileSync(path.join(fx.dir, ".claude", "refill-seats"), text);
	};

	it("refuses a malformed overflow line, naming it, even on a plan seat", async () => {
		stubClaude({ session: "10" });
		seatFile("~/.claude2\n~/.claude2 api key=K grant=200\n");
		const r = await runCore(["/implement 341"], {
			CLAUDE_CONFIG_DIR: path.join(fx.dir, ".claude2"),
		});
		expect(r.code).toBe(1);
		expect(r.stderr).toContain("REFUSED: the seat file refuses");
		expect(r.stderr).toContain(
			`${path.join(fx.dir, ".claude", "refill-seats")}:2: missing cycle-day=`,
		);
		expect(readArgvLines().some((l) => l.includes("--bg"))).toBe(false);
	});
});

describe("the launch's auth (#2236)", () => {
	const launchedBg = () => readArgvLines().some((l) => l.includes("--bg"));

	it.each(REFUSED_AUTH)(
		"refuses under %s, launching nothing",
		async (name, env) => {
			stubClaude({});
			const r = await runCore(["/implement 341"], env);
			expect(r.code).toBe(1);
			expect(r.stderr).toContain(`${name} is set`);
			expect(r.stderr).toContain("#2236");
			expect(launchedBg()).toBe(false);
		},
	);

	it("refuses an apiKeyHelper in the seat's settings", async () => {
		stubClaude({});
		const seat = path.join(fx.dir, "helped-seat");
		writeSeatHelper(seat);
		const r = await runCore(["/implement 341"], {
			CLAUDE_CONFIG_DIR: seat,
		});
		expect(r.code).toBe(1);
		expect(r.stderr).toContain("apiKeyHelper");
		expect(launchedBg()).toBe(false);
	});

	it.each(ADMITTED_AUTH)("launches on %s", async (_name, env) => {
		stubClaude({});
		expect((await runCore(["/implement 341"], env)).code).toBe(0);
		expect(launchedBg()).toBe(true);
	});
});

describe("usage", () => {
	it("refuses an empty set, printing usage", () => {
		stubClaude({});
		const r = run([]);
		expect(r.code).toBe(2);
		expect(r.stderr).toContain("usage:");
	});

	it("refuses a one-word prompt that is no slash command, launching nothing", () => {
		stubClaude({});
		const r = run(["sonnet", "/implement 341"]);
		expect(r.code).toBe(2);
		expect(r.stderr).toContain("must be a slash command: sonnet");
		expect(readArgvLines()).toEqual([]);
	});
});

describe("an unknown option", () => {
	it("is refused, naming the flag, launching nothing", () => {
		stubClaude({});
		const r = run(["--no-such-flag", "341", "/implement 341"]);
		expect(r.code).toBe(2);
		expect(r.stderr).toContain("unknown option: --no-such-flag");
		expect(readArgvLines().some((l) => l.includes("--bg"))).toBe(false);
	});
});
