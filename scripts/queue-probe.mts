#!/usr/bin/env node
// cli-args-exempt: workflow-core#7328

import { SelectionFailed } from "./lib/changed-selection.js";
import { asObject, isStrings } from "./lib/json-shape.mts";
import { launchRoute } from "./lib/launch-route.js";
import { readFdAll } from "./lib/read-fd.js";
import { takeRenders } from "./lib/run-prep.mts";
import { TOUCHED_BASES } from "./lib/test-pass-marker.js";
import { writeFd } from "./lib/write-fd.js";
import { emptiedSince, probeQueuePlan } from "./run-vitest.js";

function answer(request: Record<string, unknown>) {
	const { argv, sessionId, root, mode } = request;
	if (!isStrings(argv)) return { error: "the request named no argv" };
	const raw = asObject(request.launch) ?? {};
	const options = {
		launch: {
			argv,
			touchedBase:
				TOUCHED_BASES.find((base) => base === raw.touchedBase) ?? null,
			slotFree: raw.slotFree === true,
			passStore: raw.passStore === true,
		},
		...(typeof root === "string" ? { root } : {}),
	};
	const route = launchRoute(
		argv,
		typeof sessionId === "string" ? sessionId : null,
	);
	try {
		return {
			value:
				mode === "probe"
					? probeQueuePlan(route, options)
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
	const reply = answer(asObject(request) ?? {});
	writeFd(3, JSON.stringify({ ...reply, renders: takeRenders() }));
}
