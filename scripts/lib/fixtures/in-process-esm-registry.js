const made = new WeakSet();

module.exports = {
	make() {
		const token = {};
		made.add(token);
		return token;
	},
	/** @param {object} token */
	owns: (token) => made.has(token),
};
