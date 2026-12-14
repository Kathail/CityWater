from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.services.expr import (
    MAX_EXPR_DEPTH,
    MAX_EXPR_LENGTH,
    MAX_EXPR_TOKENS,
    ExpressionError,
    ExpressionParseError,
    evaluate,
    parse,
    safe_evaluate,
)

FIXTURES_PATH = Path(__file__).parent / "fixtures" / "expr_cases.json"


def _load_cases() -> list[dict]:
    return json.loads(FIXTURES_PATH.read_text())


@pytest.mark.parametrize("case", _load_cases(), ids=lambda c: c["expression"])
def test_expression_fixture(case: dict) -> None:
    expr = case["expression"]
    ctx = case["context"]
    expected = case["expected"]
    if expected == "error":
        with pytest.raises(ExpressionError):
            evaluate(expr, ctx)
    else:
        assert evaluate(expr, ctx) is expected


def test_safe_evaluate_returns_default_on_error() -> None:
    assert safe_evaluate("(x", {"x": 1}) is False
    assert safe_evaluate("(x", {"x": 1}, default=True) is True


def test_safe_evaluate_empty_returns_true() -> None:
    # No `show_if` = always shown.
    assert safe_evaluate(None, {}) is True
    assert safe_evaluate("", {}) is True


def test_parse_rejects_oversized_length() -> None:
    oversized = "a == 1" + " " * MAX_EXPR_LENGTH
    with pytest.raises(ExpressionParseError, match="maximum length"):
        parse(oversized)
    assert safe_evaluate(oversized, {"a": 1}) is False


def test_parse_rejects_excessive_tokens() -> None:
    many_tokens = " && ".join(["a"] * (MAX_EXPR_TOKENS // 2 + 2))
    with pytest.raises(ExpressionParseError, match="maximum of"):
        parse(many_tokens)
    assert safe_evaluate(many_tokens, {"a": True}) is False


def test_parse_rejects_excessive_nesting_depth() -> None:
    deep_parens = "(" * (MAX_EXPR_DEPTH + 1) + "a" + ")" * (MAX_EXPR_DEPTH + 1)
    with pytest.raises(ExpressionParseError, match="nesting depth"):
        parse(deep_parens)
    assert safe_evaluate(deep_parens, {"a": True}) is False

    deep_not = "!" * (MAX_EXPR_DEPTH + 1) + "a"
    with pytest.raises(ExpressionParseError, match="nesting depth"):
        parse(deep_not)
    assert safe_evaluate(deep_not, {"a": True}) is False

    # Nesting exactly at MAX_EXPR_DEPTH still works.
    ok_parens = "(" * MAX_EXPR_DEPTH + "a" + ")" * MAX_EXPR_DEPTH
    assert evaluate(ok_parens, {"a": True}) is True
