"""Draws figures/scatter.png, the old way: a script run by hand."""
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import pandas as pd

df = pd.read_csv("data/scores.csv")
fig, ax = plt.subplots(figsize=(4, 4))
ax.scatter(df["legacy"], df["adaptive"], color="#4C78A8", s=30)
lo, hi = 0.9, 1.3
ax.plot([lo, hi], [lo, hi], color="grey", linestyle="--", linewidth=1)
ax.set_xlim(lo, hi)
ax.set_ylim(lo, hi)
ax.set_xlabel("Legacy mean score")
ax.set_ylabel("Adaptive mean score")
fig.tight_layout()
fig.savefig("figures/scatter.png", dpi=150)
