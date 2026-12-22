// @vitest-environment node
// full-sweep-only: #6064
import {
	buildHostCache,
	rootedScriptCases,
} from "./lib/host-root-plugin-cache-testkit.ts";

buildHostCache();
rootedScriptCases(7);
