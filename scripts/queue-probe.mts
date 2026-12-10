#!/usr/bin/env node
// cli-args-exempt: #7328

import { SelectionFailed } from "./lib/changed-selection.js";
import { asObject } from "./lib/json-shape.mts";
import type { LaunchRoute } from "./lib/launch-route.js";
import { readFdAll } from "./lib/read-fd.js";
import { writeFd } from "./lib/write-fd.js";
import { emptiedSince, probeAndLookUp } from "./run-vitest.js";

function answer(request: Record<string, unknown>) {
	const route = request.route as LaunchRoute;
	const launch = asObject(request.launch) ?? {};
	const options = {
		launch,
		...(typeof request.root === "string" ? { root: request.root } : {}),
		...(typeof request.sessionId === "string"
			? { sessionId: request.sessionId }
			: {}),
	};
	try {
		return {
			value:
				request.mode === "probe"
					? probeAndLookUp(route, options)
					: emptiedSince(route, options),
		};
	} catch (error) {
		if (error instanceof SelectionFailed)
			return { selectionFailed: error.message };
		return { error: String(error) };
	}
}

if (import.meta.main) {
	const request: unknown = JSON.parse(readFdAll(0).toString("utf8"));
	writeFd(3, JSON.stringify(answer(asObject(request) ?? {})));
}
