/**
 * @param {number[]} a
 * @param {number[]} b
 */
function compareVersions(a, b) {
	for (let i = 0; i < Math.max(a.length, b.length); i++) {
		const diff = (a[i] ?? 0) - (b[i] ?? 0);
		if (diff !== 0) return diff;
	}
	return 0;
}

/**
 * @param {string} tag
 * @returns {[number, number, number]|null}
 */
function parseTag(tag) {
	const m = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?$/.exec(tag);
	return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

module.exports = { compareVersions, parseTag };
