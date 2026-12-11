const { REPO_QUALIFIER } = require("./exempt-markers.js");

const QUALIFIER_AT_END = new RegExp(`(?:${REPO_QUALIFIER})$`, "i");

module.exports = { QUALIFIER_AT_END };
