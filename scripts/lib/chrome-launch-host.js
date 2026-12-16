function buildHostPorts() {
	const windows = () => require("./chrome-windows.js");
	return {
		/** @param {{root: string, sid: string, command: string}} at */
		recordBefore: (at) =>
			windows().recordBefore({
				...at,
				seatProfile: (seat) => require("./chrome-profile.js").seatProfile(seat),
			}),
		/** @param {{root: string, sid: string, command: string}} at */
		recordAfter: (at) => windows().recordAfter(at),
	};
}

module.exports = { buildHostPorts };
