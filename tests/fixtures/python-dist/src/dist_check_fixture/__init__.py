"""Prints its name and version, as a console script's --version does."""

from importlib.metadata import version


def main() -> None:
    print(f"dist-check-fixture {version('dist-check-fixture')}")
