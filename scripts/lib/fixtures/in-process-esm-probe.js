#!/usr/bin/env node

const fs = require("node:fs");
const lib = require("./in-process-esm-lib.mts");
const registry = require("./in-process-esm-registry.js");

fs.writeSync(
	1,
	`${JSON.stringify({
		agree: registry.owns(lib.make()),
		count: lib.count(),
		resolves: fs.existsSync(require.resolve("./in-process-esm-lib.mts")),
		keys: Object.keys(require.cache).every(fs.existsSync),
		children: (require.cache[__filename]?.children ?? []).every((child) =>
			child.children.every((grandchild) => fs.existsSync(grandchild.filename)),
		),
	})}\n`,
);
