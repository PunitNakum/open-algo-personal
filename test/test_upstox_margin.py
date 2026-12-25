"""Upstox margin: the basket's requirement is the margin after the hedge benefit."""

from broker.upstox.mapping.margin_data import parse_margin_response


def _reply(**data: object) -> dict:
    return {"status": "success", "data": {"margins": [], **data}}


def test_a_hedged_basket_reports_the_margin_after_its_hedge_benefit() -> None:
    # A short straddle with two bought wings: each leg alone adds up to about
    # 2.15 lakh, the basket needs far less once the hedges are counted.
    result = parse_margin_response(_reply(required_margin=214761.56, final_margin=68230.4))

    assert result == {
        "status": "success",
        "data": {"total_margin_required": 68230.4, "span_margin": 0, "exposure_margin": 0},
    }


def test_an_unhedged_basket_reports_the_same_total() -> None:
    result = parse_margin_response(_reply(required_margin=150000.0, final_margin=150000.0))

    assert result["data"]["total_margin_required"] == 150000.0


def test_a_reply_without_a_usable_final_margin_is_an_error_not_zero() -> None:
    for final in (None, "68230.4", True, float("nan")):
        data: dict[str, object] = {"required_margin": 214761.56}
        if final is not None:
            data["final_margin"] = final
        result = parse_margin_response(_reply(**data))

        assert result["status"] == "error", final
        assert "total_margin_required" not in result.get("data", {})
