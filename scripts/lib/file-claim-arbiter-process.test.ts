// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { live } from "./arbiter-testkit.ts";
import { buildHostPorts } from "./file-claim-host.js";
import {
	buildWritePayload,
	docMap,
	fileClaimSandbox,
	run,
	sb,
} from "./file-claim-testkit.ts";
import { registrationsOf } from "./hook-wiring-testkit.ts";

fileClaimSandbox();

describe("the host runs the arbiter as its own process, bounded", () => {
	const fakeArbiter = (body: string) => {
		const at = path.join(
			sb.dir,
			`arbiter-${Math.random().toString(36).slice(2)}.js`,
		);
		fs.writeFileSync(at, body);
		return at;
	};
	const hostRun = (payload: Record<string, unknown>, arbiter?: string) => {
		const { arbiterCheck } = buildHostPorts(
			{ root: sb.repo },
			arbiter ? { arbiter } : {},
		);
		return run(payload, { arbiterCheck });
	};

	it("warns through the real arbiter, the whole chain unstubbed", () => {
		live(sb, "alice");
		hostRun(buildWritePayload(docMap(), { session_id: "alice" }));
		live(sb, "bob");
		const { output } = hostRun(
			buildWritePayload(docMap(), { session_id: "bob" }),
		);
		expect(output?.permissionDecision).toBeUndefined();
		expect(output?.additionalContext).toContain("also held by session alice");
	});

	it("allows an Edit whose old_string holds a NUL, which no process can take as an argument", () => {
		const r = hostRun(
			buildWritePayload(docMap(), {
				tool_input: { file_path: docMap(), old_string: "a\0b" },
			}),
		);
		expect(r.output?.permissionDecision).toBeUndefined();
		expect(r.logs.join("\n")).toMatch(/null bytes.* — write allowed unchecked/);
	});

	it("logs an arbiter that exits non-zero, and allows the write", () => {
		const r = hostRun(
			buildWritePayload(docMap()),
			fakeArbiter("process.exit(3)"),
		);
		expect(r.output).toBeNull();
		expect(r.logs).toEqual([
			`arbiter exited 3 on ${docMap()} — write allowed unchecked`,
		]);
		expect(r.names).toEqual(["guard-file-claim"]);
	});

	it("kills an arbiter that hangs, inside the hook timeout its registration gives it", () => {
		const [{ timeout }] = registrationsOf("PreToolUse", "guard-dispatch.js");
		if (typeof timeout !== "number")
			throw new Error("the hook registration no longer carries a timeout");
		const started = Date.now();
		const r = hostRun(
			buildWritePayload(docMap()),
			fakeArbiter("setTimeout(() => {}, 120000);"),
		);
		expect(r.output).toBeNull();
		expect(r.logs).toEqual([
			`arbiter timed out on ${docMap()} — write allowed unchecked`,
		]);
		expect(Date.now() - started).toBeLessThan(timeout * 1000);
	}, 40_000);
});
