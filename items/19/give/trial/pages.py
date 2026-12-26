PIECES = 10
FRAMES = 2 * PIECES
EASINGS = ["ease-in-out", "ease-out", "cubic-bezier(0.2, 0.7, 0.2, 1)"]


def shape(roll):
    r, x, y = roll.randint(16, 34), roll.randint(40, 330), roll.randint(40, 150)
    kind = roll.choice(["ring", "arch", "bar", "leaf"])
    if kind == "ring":
        inner = r - roll.randint(6, 12)
        return f"M{x} {y - r}a{r} {r} 0 1 1 0 {2 * r}a{r} {r} 0 1 1 0-{2 * r}zM{x} {y - inner}a{inner} {inner} 0 1 0 0 {2 * inner}a{inner} {inner} 0 1 0 0-{2 * inner}z"
    if kind == "arch":
        return f"M{x - r} {y + r}V{y}a{r} {r} 0 0 1 {2 * r} 0v{r}h-12v-{r}a{r - 12} {r - 12} 0 0 0-{2 * r - 24} 0v{r}z"
    if kind == "bar":
        return f"M{x - r} {y - 7}h{2 * r}v14h-{2 * r}z"
    return f"M{x - r} {y}q{r}-{r} {2 * r} 0q-{r} {r}-{2 * r} 0z"


def change(roll):
    far = roll.randint(60, 160)
    return roll.choice(
        [
            f'[{{ transform: "translateY(-{far}px)" }}, {{ transform: "none" }}]',
            f'[{{ transform: "translateX({far}px)", opacity: 0 }}, {{ transform: "none", opacity: 1 }}]',
            f'[{{ transform: "rotate({far}deg)" }}, {{ transform: "none" }}]',
            "[{ opacity: 0 }, { opacity: 1 }]",
        ]
    )


def moments(roll):
    while True:
        starts = [0]
        for _ in range(PIECES - 1):
            starts.append(starts[-1] + 10 * roll.randint(12, 45))
        spans = [(s, s + 10 * roll.randint(40, 160)) for s in starts]
        if len({t for span in spans for t in span}) == FRAMES:
            return spans


def page(roll):
    ink = "#" + "".join(f"{roll.randint(20, 90):02x}" for _ in range(3))
    ground = "#" + "".join(f"{roll.randint(228, 250):02x}" for _ in range(3))
    drawn, moved = [], []
    for i, (start, end) in enumerate(moments(roll)):
        drawn.append(
            f'    <path id="piece-{i}" d="{shape(roll)}" fill-rule="evenodd"/>'
        )
        moved.append(
            f'document.getElementById("piece-{i}").animate({change(roll)},\n'
            f'  {{ duration: {end - start}, delay: {start}, easing: "{roll.choice(EASINGS)}", fill: "both" }});'
        )
    return f"""<!doctype html>
<html><head><style>
body {{ margin: 0; background: {ground}; }}
svg {{ display: block; margin: {roll.randint(20, 60)}.25px 0 0 {roll.randint(40, 90)}.5px; }}
</style></head>
<body>
<svg width="800" height="400" viewBox="0 0 400 200">
  <g id="logo" fill="{ink}">
{chr(10).join(drawn)}
  </g>
</svg>
<script>
{chr(10).join(moved)}

Promise.all(document.getAnimations().map((a) => a.finished)).then(() => {{
  for (const a of document.getAnimations()) a.cancel();
}});
</script>
</body></html>
"""
