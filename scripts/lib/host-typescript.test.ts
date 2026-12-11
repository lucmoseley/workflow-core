// @vitest-environment node
import { describe, expect, it } from "vitest";
import { hostTypescript } from "./host-typescript.mts";

describe("hostTypescript", () => {
	it("loads this checkout's typescript, narrowed", () => {
		const loaded = hostTypescript(import.meta.dirname);
		expect(loaded.ok && typeof loaded.ts.createSourceFile).toBe("function");
	});
});
