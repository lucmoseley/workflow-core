#!/usr/bin/env node
// cli-args-exempt: workflow-core#7977

import { caught } from "./lib/caught.js";
import { asObject } from "./lib/json-shape.mts";
import { readFdAll } from "./lib/read-fd.js";
import { renderWhenFree } from "./lib/wait-render.mts";
import { writeFd } from "./lib/write-fd.js";

const say = (line: Record<string, unknown>) =>
	writeFd(3, `${JSON.stringify(line)}\n`);
const hand = (handover: object) => writeFd(4, JSON.stringify(handover));

if (import.meta.main) {
	// workflow-core#7977
	process.once("SIGTERM", () => process.exit(0));
	const request = asObject(JSON.parse(readFdAll(0).toString("utf8"))) ?? {};
	const { dir, home, session, parent } = request;
	if (
		typeof dir !== "string" ||
		typeof home !== "string" ||
		typeof parent !== "number"
	)
		say({ state: "failed", why: "the request named no tree" });
	else
		renderWhenFree(
			{
				dir,
				home,
				session: typeof session === "string" ? session : null,
				parent,
			},
			{ say, hand },
		).catch((error) => say({ state: "failed", why: caught(error).message }));
}
