# statistical-graphics

Researched: 2026-12-12

Research: health-and-fitness#920, its 2026-12-12 research comment (issuecomment-7651456000), on showing Bayesian posteriors to an expert reader.

## Main view and data check

- Show the posterior density with its interval, and keep one posterior predictive check per quantity visible beside it: "Posterior predictive checks are vital for model evaluation". Gabry, Simpson, Vehtari, Betancourt and Gelman, "Visualization in Bayesian workflow" (2019), arXiv 1709.01449 §5 [named expert]
- In a check, draw the observed data as one dark, heavy mark on top and the replicates as many thin, light marks under it. Gabry et al. 2019, Fig. 6 ("observed dataset y (dark curve) … 100 simulated datasets yrep … (thin, lighter lines)") [named expert]. bayesplot draws "the distribution of y itself on top (and in a darker shade)"; ArviZ `plot_ppc` defaults to `kind="kde"`, replicate alpha 0.2. For how each behaves [standard or field body]
- For a binned share, draw the observed value as a bar or point and the predictive median and interval as a point-range. bayesplot `ppc_bars` ("Bar plot of y with yrep medians and uncertainty intervals superimposed"), for how it behaves [standard or field body]; one adopter, so it sets no default beyond Gabry et al.'s check [unverified]

## Point masses at a bound

- Never let a density smooth a point mass into a false peak: draw the interior density from the draws outside the mass only. Wilke, *Fundamentals of Data Visualization* ch. 7 (KDEs "produce the appearance of data where none exists") [named expert]
- Two packages mark the mass itself as a vertical stem at the bound: BMA `plot.bicreg` ("a solid line at zero, with height equal to the probability") and ggdist (point masses "rendered as point masses in both density plots and histograms"; `geom_spike()`), for how each behaves [standard or field body]. As adopters they set no default for the stem's form [unverified]; nor does writing the probability beside it ("32% at 0") and saying in the caption that the stem has its own scale, though BMA's one-axis scaling invites the misreading a number prevents. No reader study compares stem, bar and label.
- For an exact view of a mixed distribution, an ECDF shows each mass as a jump of the right height and needs no binning or smoothing. Säilynoja, Bürkner and Vehtari, "Graphical test for discrete uniformity and its applications in goodness-of-fit evaluation and multiple sample comparison" (2022), arXiv 2103.10522 [named expert]

## Judging a fit

- Judge fit with an ECDF view, the empirical CDF against the fitted one or their difference within a simultaneous band, never a histogram: "histograms can be sensitive to the number and placement of the bins", and the difference plot gives "a more dynamic range". Säilynoja et al. 2022, Fig. 3 [named expert]; Wilke ch. 8 (ECDFs and q-q plots "require no arbitrary parameter choices, and they show all of the data at once") [named expert]. ArviZ `plot_ecdf` (difference option) and bayesplot `ppc_pit_ecdf` (simultaneous bands), for how each behaves [standard or field body]
- A fitted curve over the KDE may stay for shape; the overlay and the difference plot are used together, and no source says the difference must replace the overlay. Säilynoja et al. 2022 [named expert]
- A KDE at a bounded edge slopes down falsely: "an edge effect due to the density estimator used". Use a bounded estimator (ggdist's reflection method) or the ECDF there. Gabry et al. 2019, Fig. 9 [named expert]; ggdist `stat_halfeye`, for how it behaves [standard or field body]

## Prior against posterior

- Put the prior and posterior on one shared x axis in one panel, the posterior emphasised and the prior the quiet reference behind it. Gelman et al., "Bayesian workflow" (2020), arXiv 2011.01808 §6.3, Fig. 23 [named expert]. easystats `see` (prior layer behind, `priors_alpha` 0.4), rstanarm `posterior_vs_prior` and ArviZ `plot_dist_comparison` do so, for how each behaves [standard or field body]
- A dashed prior line rests on one adopter (the bayesplay vignette) and sets no default [unverified]. A one-number prior drawn as one labelled vertical line is the research's own inference and sets no default [unverified].

## Intervals

- ggdist `stat_halfeye` (`median_qi`, the interval as a bar under the density), and bayesplot `MCMC-intervals` (`point_est` "median") each show the median and a central interval from the draws, for how each behaves [standard or field body]. No named expert's reasoning for it was read, so as two adopters they set no default [unverified]. That an HDI can break into pieces with masses at a bound or several modes is the research's own reasoning [unverified].
- Interval levels differ by package: 50% + 90% (bayesplot), 66% + 95% (ggdist), 94% (ArviZ: "Friendly reminder of the arbitrary nature of commonly used values like 95%"), for how each behaves [standard or field body]. No source sets one level; stating the level once per figure is the research's own advice and sets no default [unverified].

## Small multiples

- Share the x axis within a quantity across panels, align every baseline and axis, and order panels by a meaningful key: "I generally recommend against using different axis scalings in separate panels". Wilke ch. 21 [named expert]. Axes may run free across different quantities, as bayesplot's facets do for different parameters, for how it behaves [standard or field body].
- Hide density y ticks and keep a baseline: the y height of a density carries no reading for an expert. ArviZ `plot_posterior` and bayesplot `mcmc-distributions.R` both do so, for how each behaves [standard or field body]; with Wilke ch. 23's data-ink rule below [named expert].
- Panels wide and short: Cleveland's banking to 45° gives a wide panel for a peaked density. Heer and Agrawala, "Multi-Scale Banking to 45 Degrees", IEEE TVCG 12(5), 2006 [named expert]. No source gives a ratio for densities; a 2.5:1 to 4:1 panel sets no default [unverified].

## Colour

- Grey plus two accents, one role per colour, the same colour for the same role on every panel; baseline colours "do not compete for attention". Wilke ch. 4 and ch. 19 (three to five categories) [named expert]; Few, "Practical Rules for Using Color in Charts" (2008), rules 4 and 5 [named expert]
- Never colour alone: pair it with line style or a direct label in the role colour, in place of a legend; thicken thin coloured lines. Okabe and Ito, "Color Universal Design" [named expert]; Few 2008 [named expert]
- Lines and marks need 3:1 contrast against their background. WCAG 2.2 SC 1.4.11 [standard or field body]. Computed: Okabe-Ito #0072B2 5.19:1 on white; #D55E00 3.87:1 on white; #999999 2.85:1 on white fails.

## Clutter

- Remove ink that carries no data (frames, dense grids, legends that repeat labels; density y ticks under §Small multiples) but keep a baseline, sparse x ticks and meaningful reference lines: "Maximize the data-ink ratio, within reason". Wilke ch. 23, quoting Tufte [named expert]; Few 2008, rule 7 [named expert]
- Keep few mark roles per panel and put further diagnostics behind an interaction: attention's capacity limits "strongly modulate the effectiveness of information visualizations"; §6.3, "limit the visualization to only show a couple of categories at a time", the user interacting "to see different categories". Haroz and Whitney, IEEE TVCG 18(12), 2012 [named expert]. No source gives a count; "about four roles" sets no default [unverified].
- For thousands of joint draws, use small transparent points under contours, or a 2D histogram or hex bins: "no transparency setting can address both at the same time". Wilke ch. 18 [named expert]

## Type size

- Size chart text by the visual angle of its capitals: preferred 20–22 arcmin, minimum 15 arcmin. FAA Human Factors Design Standard (2003), ch. 5 and §5.6.1, citing ANSI 1988 and MIL-STD-1472F [standard or field body]. Convert for the target screen and viewing distance. Worked example, on inputs the research measured for one screen and font, not sourced figures [unverified]: cap height 0.70 em, 0.179 mm per CSS px, 0.5 m away; 15 arcmin is then a 17.4 px font and 20 arcmin 23.2 px.
- Default chart text is "almost certainly" too small; check figures at their true size. Wilke ch. 24 [named expert]. Two text sizes inside a chart is the research's own inference and sets no default [unverified].
- No source gives a line weight in px for these roles; the weights the research derived set no default [unverified].

## Tools

- bayesplot (R), ArviZ (Python) and ggdist (R) implement the checks, ECDF bands and interval displays above; their docs are the top tier for what each does [standard or field body], and Gabry et al. and Säilynoja et al. [named expert] vouch for the checks and ECDF bands that bayesplot and ArviZ draw; no source read vouches for ggdist itself, so using it sets no default [unverified].
- The installed `dataviz` skill carries a colour formula with a runnable palette validator, for light and dark themes; role colours (Okabe-Ito accents, grey baseline) can be run through it. The skill's description, for what it does [standard or field body]; WCAG 1.4.11 [standard or field body] and Okabe and Ito [named expert] set what a palette must meet; no source vouches for checking it by this validator, so using it sets no default [unverified].
- Unread: Tufte, *The Visual Display of Quantitative Information* (paywalled); NUREG-0700 (download refused); HFES 100 and ISO 9241-303 (paywalled); Gelman 2016, "Why I prefer 50% rather than 95% intervals", seen only through a search summary.
