const BASH_OUTPUT_MAX_CHARS = 10_000; // measured #8196: re-runs past the 2 KB preview at 32-44% leave ~4% of tokens saved

module.exports = { BASH_OUTPUT_MAX_CHARS };
