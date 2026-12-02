import { vi } from "vitest";
import { launchEnv } from "./suite-handoff.js";

export function stubLaunch(launch: Record<string, unknown>) {
	for (const [key, value] of Object.entries(launchEnv(launch)))
		vi.stubEnv(key, value as string);
}
