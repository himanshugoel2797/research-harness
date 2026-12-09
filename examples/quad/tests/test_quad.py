"""Oracle for the example task: `roots` must return the two real roots."""

import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "scripts"))

from quad import roots  # noqa: E402


def test_two_real_roots():
    assert sorted(roots(1, -3, 2)) == [1.0, 2.0]


def test_another_pair():
    assert sorted(roots(1, 0, -4)) == [-2.0, 2.0]
