#!/usr/bin/env node

const lib = require("./in-process-esm-ballast.mts");

const length =
	process.argv[2] === "esm" ? lib.hold() : lib.makeBallast().length;

require("node:fs").writeSync(1, `${length}\n`);
