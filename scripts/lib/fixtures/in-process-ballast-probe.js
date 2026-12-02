#!/usr/bin/env node

const lib = require("./in-process-esm-ballast.mts");

// #6277
require("./in-process-esm-registry.js");

const mode = process.argv[2];
if (mode === "graph") require("./in-process-cjs-ballast.js");
require("./in-process-esm-lib.mts");

const length = mode === "esm" ? lib.hold() : lib.makeBallast().length;

require("node:fs").writeSync(1, `${length}\n`);
