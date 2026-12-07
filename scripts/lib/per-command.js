/**
 * #7321
 * @template {object} K
 * @template V
 * @param {(key: K) => V} compute
 * @returns {(key: K) => V}
 */
function perCommand(compute) {
	/** @type {WeakMap<K, V>} */
	const memo = new WeakMap();
	return (key) => {
		if (!memo.has(key)) memo.set(key, compute(key));
		return /** @type {V} */ (memo.get(key));
	};
}

module.exports = { perCommand };
