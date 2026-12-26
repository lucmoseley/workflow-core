/** Which of the two sets of inputs this check uses: "repair" is shown to a repairing agent, "score" never is. */
export const SET = process.env.TRIAL_SET;
if (!["repair", "score"].includes(SET))
	throw new Error(`TRIAL_SET is "${SET}", not repair or score`);

/** A seed that the other set never draws from. */
export const seedOf = (n) => (SET === "score" ? n + 0x40_00_00_00 : n);

/** This set's part of a hand-written list: every third entry for a repair, the others for the score. */
export const share = (list) =>
	list.filter((_, i) => (i % 3 === 0) === (SET === "repair"));
