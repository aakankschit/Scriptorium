"""Example pipeline step: compute a result and write the small table a figure cell draws.

Heavy or slow work belongs in scripts like this one, never in figure cells: a cell
only loads a table from data/processed/ and plots it, so it re-runs in about a second.

    uv run python code/pipeline/make_summary.py
"""

from pathlib import Path

import numpy as np
import pandas as pd

OUT = Path(__file__).resolve().parents[2] / "data" / "processed" / "summary.csv"


def main() -> None:
    budget = np.arange(1, 11)
    rows = [
        {"group": group, "x": int(b), "y": round(float(plateau * (1 - np.exp(-b / 3))), 3)}
        for group, plateau in (("A", 0.92), ("B", 0.74))
        for b in budget
    ]
    OUT.parent.mkdir(parents=True, exist_ok=True)
    pd.DataFrame(rows).to_csv(OUT, index=False)
    print(f"wrote {OUT}")


if __name__ == "__main__":
    main()
