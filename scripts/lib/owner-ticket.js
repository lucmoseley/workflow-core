const OWNER_NAME = /^implement-(\d+)(?:-|$)/;

/**
 * #7117
 * @param {string} name
 * @returns {number|null}
 */
function ownerTicketOf(name) {
	const named = OWNER_NAME.exec(name);
	return named === null ? null : Number(named[1]);
}

module.exports = { ownerTicketOf };
