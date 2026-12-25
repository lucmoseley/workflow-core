// guess, #2306
const PROBE_TIMEOUT_MS = 120_000;
const PROBE_ARGV = ["-p", "/usage", "--permission-mode", "manual"];
const PROBE_CWD = "/";

module.exports = { PROBE_ARGV, PROBE_CWD, PROBE_TIMEOUT_MS };
