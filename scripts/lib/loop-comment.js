const LOOP_COMMENT_PREFIX = "Refill loop: ";

/** @param {string} text */
const buildLoopComment = (text) => `${LOOP_COMMENT_PREFIX}${text}`;

module.exports = { buildLoopComment };
