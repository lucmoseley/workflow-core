from sheet import answer, measure, read

start = measure.palette(read("/trial/start"))
css = read("/trial/work")
try:
    held = list(measure.limits(css, start))
except SystemExit as err:
    held = [(False, str(err))]
answer(len(held), [f"a limit of the task: {words}" for holds, words in held if not holds])
