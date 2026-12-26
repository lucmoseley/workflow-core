import told from "./told.json" with { type: "json" };

export const { failures: MOST_TOLD, chars: MOST_CHARS, tries: TRIES } = told; // guess, #8587

export const SET = process.env.TRIAL_SET;
if (!["repair", "score"].includes(SET))
	throw new Error(`TRIAL_SET is "${SET}", not repair or score`);

export const seedOf = (n) => (SET === "score" ? n + 0x40_00_00_00 : n);

export const share = (list) =>
	list.filter((_, i) => (i % 3 === 0) === (SET === "repair"));
