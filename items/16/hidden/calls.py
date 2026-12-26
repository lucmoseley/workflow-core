"""What a script asks of the picker, as code that a failure can quote."""

CALLS = {
    "dishes": "picker.dish_scores(day.model, day.log, day.draws)",
    "challenges": "picker.challenge_order(day.model, day.config, day.draws)",
    "garlic": "picker.no_garlic(day.model, day.log, day.draws, day.seed)",
    "meals": "picker.order_scores(day.model, day.log, day.cands, day.draws, prices=day.prices, seed=day.seed)",
    "second": "picker.order_scores(day.model, day.log, day.cands, day.draws, prices=day.prices, seed=day.seed, first=day.first)",
    "morning": "picker.todays_picks(day.model, day.log, day.cands, day.draws, settings=day.settings, "
    "scores=picker.dish_scores(day.model, day.log, day.draws), prices=day.prices, seed=day.seed)",
}
