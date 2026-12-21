import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { readJson } from "./file-read.js";
import { asObject } from "./json-shape.mts";

export interface HandOff {
	passed: unknown;
	scope: unknown;
	fileSeconds: unknown;
	unit: "seconds" | "worker-seconds";
}

export type HandOffRead =
	| { state: "read"; handOff: HandOff }
	| { state: "absent" }
	| { state: "unreadable"; why: string };

export function makeHandOff(): string | null {
	try {
		return path.join(
			fs.mkdtempSync(path.join(os.tmpdir(), "pytest-scope-")),
			"scope.json",
		);
	} catch {
		return null;
	}
}

export function takeHandOff(file: string): HandOffRead {
	const got = readJson(file);
	fs.rmSync(path.dirname(file), { recursive: true, force: true });
	if (got.state === "absent") return { state: "absent" };
	if (got.state === "unreadable")
		return { state: "unreadable", why: got.message };
	const result = asObject(got.data);
	if (result === null)
		return { state: "unreadable", why: "it holds no JSON object" };
	return {
		state: "read",
		handOff: {
			passed: result.passed,
			scope: result.scope,
			fileSeconds: result.fileSeconds,
			unit: result.unit === "seconds" ? "seconds" : "worker-seconds",
		},
	};
}
