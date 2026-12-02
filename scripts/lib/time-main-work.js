// #6331
const path = require("node:path");
const { startWorkTimer } = require("./work-timer.js");

const main = require.resolve(path.resolve(process.argv[1] ?? ""));
require(main);
delete require.cache[main];
startWorkTimer();
