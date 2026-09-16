"""Decoded-linear WB and display-referred tones; synthetic mathematical fixtures."""

import numpy as np
import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from raw_studio.imaging import render, srgb_to_linear
from raw_studio.models import Adjustments, WhiteBalanceRequest
from raw_studio.white_balance import white_balance_payload


@pytest.mark.parametrize("reason", ["dark", "bright", "nan", "inf", "textured", "gain", "tiny"])
def test_unsuitable_neutral_patch_rejected(reason):
    source = np.full((9, 9, 3), 0.2, dtype=np.float32)
    if reason in {"dark", "bright", "nan", "inf"}:
        source[4, 4, 0] = {"dark": 0.003, "bright": 0.98, "nan": np.nan, "inf": np.inf}[reason]
    elif reason == "textured":
        source[::2, :, 1] = 0.4
    elif reason == "gain":
        source[:, :, 0] = 0.02
    elif reason == "tiny":
        source = source[:2, :4]
    with pytest.raises(HTTPException) as error:
        white_balance_payload(source, WhiteBalanceRequest(frame={}, x=0.5, y=0.5), {
            "width": source.shape[1], "height": source.shape[0]
        })
    assert error.value.status_code == 422
    assert any(word in error.value.detail.lower() for word in (
        "dark", "bright", "clipped", "finite", "uniform", "gain", "small", "pixels"
    ))


def test_thumbnail_renderer_version_invalidates_prior_engine_cache():
    import hashlib
    import json

    from raw_studio.thumbnails import cache_key

    record = {"id": "sample", "adjustments": Adjustments().model_dump()}
    old_key = hashlib.sha256(json.dumps(
        ["thumbnail-v2-frame", record["id"], Adjustments(**record["adjustments"]).model_dump()], sort_keys=True,
    ).encode()).hexdigest().encode()
    assert cache_key(record) != old_key


def test_sampler_rejects_changed_source_dimensions():
    with pytest.raises(HTTPException) as error:
        white_balance_payload(
            np.full((9, 9, 3), 0.2, dtype=np.float32),
            WhiteBalanceRequest(frame={}, x=0.5, y=0.5), {"width": 18, "height": 18},
        )
    assert error.value.status_code == 409
    assert "reimport" in error.value.detail


@pytest.mark.parametrize("shadows,highlights", [(-100, -100), (-100, 100), (100, -100), (100, 100)])
def test_tones_follow_frozen_formula_monotone_and_fixed_endpoints(shadows, highlights):
    display = np.arange(256, dtype=np.uint8).reshape(1, 256, 1).repeat(3, axis=2)
    source = srgb_to_linear(display)
    t = display.astype(np.float64) / 255
    expected = np.rint(255 * t * (
        1 + 0.8 * (shadows / 100) * (1 - t)**2
        + 0.8 * (highlights / 100) * t * (1 - t)
    )).astype(np.uint8)
    actual = render(source, Adjustments(shadows=shadows, highlights=highlights))
    np.testing.assert_array_equal(actual, expected)
    assert np.all(np.diff(actual[0, :, 0].astype(int)) >= 0)
    np.testing.assert_array_equal(actual[:, [0, -1]], display[:, [0, -1]])


def test_adjustment_defaults_and_numeric_validation():
    defaults = Adjustments().model_dump()
    assert {key: defaults[key] for key in (
        "white_balance_red", "white_balance_blue", "highlights", "shadows"
    )} == {"white_balance_red": 1, "white_balance_blue": 1, "highlights": 0, "shadows": 0}
    for key in ("white_balance_red", "white_balance_blue"):
        for value in (True, "1", None, 0.249, 4.001, float("nan"), float("inf")):
            with pytest.raises(ValidationError):
                Adjustments(**{key: value})
        for value in (0.25, 1, 4):
            assert getattr(Adjustments(**{key: value}), key) == value
    for key in ("highlights", "shadows"):
        for value in (-100.001, 100.001, float("nan"), float("inf")):
            with pytest.raises(ValidationError):
                Adjustments(**{key: value})
        for value in (-100, 0, 100):
            assert getattr(Adjustments(**{key: value}), key) == value


def test_white_balance_gains_correct_linear_cast_before_exposure_and_hdr():
    source = np.full((9, 9, 3), [0.1, 0.2, 0.4], dtype=np.float32)
    neutral = np.full_like(source, 0.2)
    for tone_mapping in ("none", "reinhard"):
        actual = render(source, Adjustments(
            white_balance_red=2, white_balance_blue=0.5,
            exposure=0.3, tone_mapping=tone_mapping,
        ))
        expected = render(neutral, Adjustments(exposure=0.3, tone_mapping=tone_mapping))
        np.testing.assert_array_equal(actual, expected)
    np.testing.assert_array_equal(source, np.full_like(source, [0.1, 0.2, 0.4]))
