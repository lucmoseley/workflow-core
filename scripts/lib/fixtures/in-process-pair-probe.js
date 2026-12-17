#!/usr/bin/env node

const fs = require("node:fs");
const { sum } = require("./in-process-pair-lib.mts");

fs.writeSync(1, String(sum));
