# statistical-graphics

Researched: 2026-12-12

Research: health-and-fitness #920, its 2026-12-12 research comment (issuecomment-7651456000), on showing Bayesian posteriors to an expert reader.

## Main view and data check

- Show the posterior density with its interval, and keep one posterior predictive check per quantity visible beside it: "Posterior predictive checks are vital for model evaluation". Gabry, Simpson, Vehtari, Betancourt and Gelman, "Visualization in Bayesian workflow" (2019), arXiv 1709.01449 §5 [named expert]
- In a check, draw the observed data as one dark, heavy mark on top and the replicates as many thin, light marks under it. Gabry et al. 2019, Fig. 6 ("observed dataset y (dark curve) … 100 simulated datasets yrep … (thin, lighter lines)") [named expert]. bayesplot draws "the distribution of y itself on top (and in a darker shade)"; ArviZ `plot_ppc` defaults to `kind="kde"`, replicate alpha 0.2. For how each behaves [standard or field body]
- For a binned share, draw the observed value as a bar or point and the predictive median and interval as a point-range. bayesplot `ppc_bars` ("Bar plot of y with yrep medians and uncertainty intervals superimposed"), for how it behaves [standard or field body]; one adopter, so it sets no default beyond Gabry et al.'s check [unverified]

## Point masses at a bound

- Give a point mass its own mark: a vertical stem at the bound with its probability written beside it ("32% at 0"), and draw the interior density from the draws outside the mass only, so smoothing does not turn the mass into a false peak. Hoeting, Raftery and Madigan, BMA `plot.bicreg` ("a solid line at zero, with height equal to the probability") [named expert]; Kay, ggdist NEWS (point masses "rendered as point masses in both density plots and histograms"; `geom_spike()`) [named expert]; Wilke, *Fundamentals of Data Visualization* ch. 7 (KDEs "produce the appearance of data where none exists") [named expert]
- BMA scales the stem and the density on one axis; write the probability as a number, and say in the caption that the stem has its own scale. No reader study compares stem, bar and label [unverified].
- For an exact view of a mixed distribution, an ECDF shows each mass as a jump of the right height and needs no binning or smoothing. Säilynoja, Bürkner and Vehtari, "Graphical test for discrete uniformity and its applications in goodness-of-fit evaluation and multiple sample comparison" (2022), arXiv 2103.10522 [named expert]

## Judging a fit

- Judge fit with an ECDF view, the empirical CDF against the fitted one or their difference within a simultaneous band, never a histogram: "histograms can be sensitive to the number and placement of the bins", and the difference plot gives "a more dynamic range". Säilynoja et al. 2022, Fig. 3 [named expert]; Wilke ch. 8 (ECDFs and q-q plots "require no arbitrary parameter choices, and they show all of the data at once") [named expert]. ArviZ `plot_ecdf` (difference option) and bayesplot `ppc_pit_ecdf` (simultaneous bands), for how each behaves [standard or field body]
- A fitted curve over the KDE may stay for shape; the sources use the overlay and the difference plot together.
- A KDE at a bounded edge slopes down falsely: "an edge effect due to the density estimator used". Use a bounded estimator (ggdist's reflection method) or the ECDF there. Gabry et al. 2019, Fig. 9 [named expert]; ggdist `stat_halfeye`, for how it behaves [standard or field body]

## Prior against posterior

- Put the prior and posterior on one shared x axis in one panel, the posterior emphasised and the prior the quiet reference behind it. Gelman et al., "Bayesian workflow" (2020), arXiv 2011.01808 §6.3, Fig. 23 [named expert]; easystats `see` (prior layer behind, `priors_alpha` 0.4) [named expert]; rstanarm `posterior_vs_prior` [named expert]; ArviZ `plot_dist_comparison`, for how it behaves [standard or field body]
- A dashed prior line rests on one adopter (the bayesplay vignette) and sets no default [unverified]. A one-number prior is one labelled vertical line.

## Intervals

- Use the median and a central interval computed from the draws; with masses at a bound or several modes, an HDI can break into pieces. Draw the interval as a bar under the density (ggdist's half-eye), not as shading under the curve. Kay, ggdist `stat_halfeye` (`median_qi`) [named expert]; bayesplot `MCMC-intervals` (`point_est` "median") [named expert]
- The level is a convention; state it once per figure. Package pairs differ: 50% + 90% (bayesplot), 66% + 95% (ggdist), 94% (ArviZ: "Friendly reminder of the arbitrary nature of commonly used values like 95%"). ggdist, bayesplot [named expert]; ArviZ rc template, for how it behaves [standard or field body]. No source sets one level.

## Small multiples

- Share the x axis within a quantity across panels, align every baseline and axis, and order panels by a meaningful key: "I generally recommend against using different axis scalings in separate panels". Wilke ch. 21 [named expert]. Axes may run free across different quantities, as bayesplot's facets do for different parameters, for how it behaves [standard or field body].
- Hide density y ticks and keep a baseline: the y height of a density carries no reading for an expert. ArviZ `plot_posterior` and bayesplot `mcmc-distributions.R` both do so, for how each behaves [standard or field body]; with Wilke ch. 23's data-ink rule below [named expert].
- Panels wide and short: Cleveland's banking to 45° gives a wide panel for a peaked density. Heer and Agrawala, "Multi-Scale Banking to 45 Degrees", IEEE TVCG 12(5), 2006 [named expert]. No source gives a ratio for densities; a 2.5:1 to 4:1 panel sets no default [unverified].

## Colour

- Grey plus two or three accents, one role per colour, the same colour for the same role on every panel; baseline colours "do not compete for attention". Wilke ch. 4 and ch. 19 (three to five categories) [named expert]; Few, "Practical Rules for Using Color in Charts" (2008), rules 4 and 5 [named expert]
- Never colour alone: pair it with line style or a direct label in the role colour, in place of a legend; thicken thin coloured lines. Okabe and Ito, "Color Universal Design" [named expert]; Few 2008 [named expert]
- Lines and marks need 3:1 contrast against their background. WCAG 2.2 SC 1.4.11 [standard or field body]. Computed: Okabe-Ito #0072B2 5.19:1 on white; #D55E00 3.87:1 on white; #999999 2.85:1 on white fails.

## Clutter

- Remove ink that carries no data (frames, density ticks, dense grids, legends that repeat labels) but keep a baseline, sparse x ticks and meaningful reference lines: "Maximize the data-ink ratio, within reason". Wilke ch. 23, quoting Tufte [named expert]; Few 2008, rule 7 [named expert]
- Keep few mark roles per panel and put further diagnostics behind an interaction: attention's capacity limits "strongly modulate the effectiveness of information visualizations". Haroz and Whitney, IEEE TVCG 18(12), 2012, §6.3 [named expert]. No source gives a count; "about four roles" sets no default [unverified].
- For thousands of joint draws, use small transparent points under contours, or a 2D histogram or hex bins: "no transparency setting can address both at the same time". Wilke ch. 18 [named expert]

## Type size

- Size chart text by the visual angle of its capitals: preferred 20–22 arcmin, minimum 15 arcmin. FAA Human Factors Design Standard (2003), ch. 5 and §5.6.1, citing ANSI 1988 and MIL-STD-1472F [standard or field body]. Convert for the target screen and viewing distance (cap height ≈ 0.7 em in common sans fonts): at 0.179 mm per CSS px and 0.5 m, 15 arcmin is a 17.4 px font and 20 arcmin 23.2 px.
- Default chart text is "almost certainly" too small; use two text sizes inside a chart, and check figures at their true size. Wilke ch. 24 [named expert]
- No source gives a line weight in px for these roles; the weights the research derived set no default [unverified].

## Tools

- bayesplot (R), ArviZ (Python) and ggdist (R) implement the checks, ECDF bands and interval displays above; their docs are the top tier for what each does [standard or field body], and the defaults to use rest on Gabry et al., Säilynoja et al. and Kay [named expert].
- The installed `dataviz` skill carries a colour formula with a runnable palette validator, for light and dark themes; run role colours (Okabe-Ito accents, grey baseline) through it. The skill's description, for what it does [standard or field body]; the default to use it rests on WCAG 1.4.11 [standard or field body] and Okabe and Ito [named expert].
- Unread: Tufte, *The Visual Display of Quantitative Information* (paywalled); NUREG-0700 (download refused); HFES 100 and ISO 9241-303 (paywalled); Gelman 2016, "Why I prefer 50% rather than 95% intervals", seen only through a search summary.
