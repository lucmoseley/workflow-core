const CI_WORKFLOW = ".github/workflows/workflow-core-ci.yml";

const CORE_MARKER = "# CORE-OWNED.";

/** @type {readonly import("./workflow-core-config.js").Command[]} */
const CI_COMMANDS = ["check", "lint", "typecheck"];

/** @param {string} text */
const isCoreWorkflow = (text) => text.startsWith(CORE_MARKER);

module.exports = { CI_COMMANDS, CI_WORKFLOW, CORE_MARKER, isCoreWorkflow };
