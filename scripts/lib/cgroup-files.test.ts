// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { cgroupOf, oomKillsOf } from "./cgroup-files.mts";
import { buildMemoryEvents } from "./proc-fake.ts";

describe("oomKillsOf", () => {
	it("reads memory.events' oom_kill count from after the peak, 0 where absent", () => {
		expect(oomKillsOf("62914560\noom_kill 1\n")).toBe(1);
		expect(oomKillsOf("62914560\noom_kill 0\n")).toBe(0);
		expect(oomKillsOf("62914560\n")).toBe(0);
	});
});

describe("cgroupOf", () => {
	it("reads the unified hierarchy's path, null where there is none", () => {
		expect(cgroupOf("1:name=systemd:/a\n0::/user.slice/x.scope\n")).toBe(
			"/user.slice/x.scope",
		);
		expect(cgroupOf("1:name=systemd:/a\n")).toBeNull();
	});
});

const own = fs.existsSync("/proc/self/cgroup")
	? cgroupOf(fs.readFileSync("/proc/self/cgroup", "utf8"))
	: null;
const events = path.join("/sys/fs/cgroup", own ?? "", "memory.events");

describe("the memory.events fake", () => {
	it.skipIf(own === null || !fs.existsSync(events))(
		"holds rows the kernel writes",
		() => {
			const keys = (text: string) =>
				text
					.trim()
					.split("\n")
					.map((row) => row.split(" ")[0]);
			const real = keys(fs.readFileSync(events, "utf8"));
			for (const key of keys(buildMemoryEvents(1))) expect(real).toContain(key);
		},
	);
});
