"""Single-image detail: strict state and deterministic known-truth quality fixtures."""

import numpy as np
import pytest
from pydantic import ValidationError
from raw_studio.models import Adjustments
from test_api import make_client, upload
from test_detail_api import pattern_bytes


def test_detail_state_defaults_persists_and_reloads(tmp_path):
    client = make_client(tmp_path)
    record = upload(client, pattern_bytes("noise", (40, 30))).json()
    assert record["adjustments"]["detail"] == {"luminance": 0, "color": 0, "sharpening": 0}
    url = f"/api/images/{record['id']}"
    edits = {"detail": {"luminance": 23, "color": 61.5, "sharpening": 87}}
    response = client.put(url + "/adjustments", json=edits)
    assert response.status_code == 200, response.text
    restored = make_client(tmp_path).get("/api/images").json()[0]
    assert restored["adjustments"]["detail"] == edits["detail"]
    assert Adjustments().model_dump()["detail"] == {"luminance": 0, "color": 0, "sharpening": 0}


@pytest.mark.parametrize("field", ["luminance", "color", "sharpening"])
@pytest.mark.parametrize("value", [-1, 101, True, False, "25", None, float("inf"), float("nan")])
def test_detail_strict_numeric_validation(field, value):
    with pytest.raises(ValidationError):
        Adjustments(detail={field: value})


def test_detail_rejects_unknown_fields():
    with pytest.raises(ValidationError):
        Adjustments(detail={"radius": 2})


def luminance_fixture():
    _y, x = np.indices((128, 192))
    truth = np.full((128, 192), 0.25)
    truth[:, 96:] = 0.6
    truth[80:] += 0.045 * np.sin(x[80:] * np.pi / 4)
    noisy = truth + np.random.default_rng(1701).normal(0, 0.025, truth.shape)
    return np.repeat(truth[..., None], 3, axis=2).astype(np.float32), np.repeat(
        noisy[..., None], 3, axis=2
    ).astype(np.float32)


def test_luminance_denoise_improves_known_truth_without_erasing_edges_or_texture():
    from raw_studio.imaging import render

    truth, noisy = luminance_fixture()
    clean = render(truth, Adjustments()).astype(float)
    before = render(noisy, Adjustments()).astype(float)
    after = render(noisy, Adjustments(detail={"luminance": 100})).astype(float)
    flat = np.s_[8:70, 8:85]
    mse_before = np.mean((before[flat] - clean[flat]) ** 2)
    mse_after = np.mean((after[flat] - clean[flat]) ** 2)
    assert mse_after < 0.45 * mse_before
    edge = after[8:70, 99:103].mean() - after[8:70, 89:93].mean()
    clean_edge = clean[8:70, 99:103].mean() - clean[8:70, 89:93].mean()
    assert edge / clean_edge > 0.97
    texture = np.std(after[88:120, 8:85].mean(axis=0))
    clean_texture = np.std(clean[88:120, 8:85].mean(axis=0))
    assert texture / clean_texture > 0.8
    print(
        {
            "luma_mse_before": mse_before,
            "luma_mse_after": mse_after,
            "edge_retention": edge / clean_edge,
            "texture_retention": texture / clean_texture,
        }
    )


def compressed(rgb):
    return np.arcsinh(4 * rgb.astype(float)) / np.arcsinh(4)


def expand(rgb):
    return (np.sinh(rgb * np.arcsinh(4)) / 4).astype(np.float32)


def luma(rgb):
    return rgb[..., 0] * 0.2126 + rgb[..., 1] * 0.7152 + rgb[..., 2] * 0.0722


def color_fixture():
    truth = np.full((96, 160, 3), 0.45)
    color = np.array([0.16, -0.04, -0.0746814404432133])
    color -= luma(color)
    truth[:, 80:] += color
    noise = np.random.default_rng(1702).normal(0, 0.025, truth.shape)
    noise -= luma(noise)[..., None]
    return truth, truth + noise


def test_color_denoise_preserves_luminance_and_equal_luma_color_edge():
    from raw_studio.imaging import render
    from raw_studio.single_frame import apply_detail

    truth, noisy = color_fixture()
    source = expand(noisy)
    settings = Adjustments(detail={"color": 100})
    after = compressed(apply_detail(source, settings.detail))
    flat = np.s_[8:80, 8:70]
    mse_before = np.mean((noisy[flat] - truth[flat]) ** 2)
    mse_after = np.mean((after[flat] - truth[flat]) ** 2)
    assert mse_after < 0.3 * mse_before
    np.testing.assert_allclose(luma(after), luma(compressed(source)), atol=3e-8, rtol=0)
    edge = after[8:80, 81:85].mean(axis=(0, 1)) - after[8:80, 75:79].mean(axis=(0, 1))
    clean_edge = truth[0, 90] - truth[0, 70]
    assert np.linalg.norm(edge) / np.linalg.norm(clean_edge) > 0.97
    drift = np.max(np.abs((after[flat] - truth[flat]).mean(axis=(0, 1))))
    assert drift < 0.002
    assert np.any(render(source, settings) != render(source, Adjustments()))
    print(
        {
            "chroma_mse_before": mse_before,
            "chroma_mse_after": mse_after,
            "color_edge_retention": np.linalg.norm(edge) / np.linalg.norm(clean_edge),
            "color_drift": drift,
        }
    )


def test_sharpening_increases_edge_acutance_without_halos_or_chroma_changes():
    from raw_studio.imaging import render
    from raw_studio.single_frame import apply_detail

    x = np.arange(160)
    edge = 0.3 + 0.3 * (1 + np.tanh((x - 80) / 2)) / 2
    rgb = np.broadcast_to(edge[None, :, None], (48, 160, 3)).copy()
    rgb += [0.05, -0.01, -0.04]
    source = expand(rgb)
    settings = Adjustments(detail={"sharpening": 100})
    actual = compressed(apply_detail(source, settings.detail))
    before = compressed(source)
    sharp_gradient = np.max(np.diff(luma(actual)[20]))
    old_gradient = np.max(np.diff(luma(before)[20]))
    assert sharp_gradient > 1.04 * old_gradient
    np.testing.assert_allclose(
        actual - luma(actual)[..., None], before - luma(before)[..., None], atol=3e-8, rtol=0
    )
    assert luma(actual).min() >= luma(before).min() - 3e-8
    assert luma(actual).max() <= luma(before).max() + 3e-8
    assert np.max(np.abs(luma(actual) - luma(before))) <= 0.02500003
    assert np.any(render(source, settings) != render(source, Adjustments()))
    print(
        {
            "edge_gradient_before": old_gradient,
            "edge_gradient_after": sharp_gradient,
            "max_sharpen_delta": np.max(np.abs(luma(actual) - luma(before))),
        }
    )


@pytest.mark.parametrize(
    "strengths",
    [
        {"luminance": 100},
        {"color": 100},
        {"sharpening": 100},
        {"luminance": 100, "color": 100, "sharpening": 100},
    ],
)
def test_finite_halo_exact_float_partition_independence(strengths):
    from raw_studio.imaging import correction_renderer
    from raw_studio.single_frame import apply_detail, filtered_tiles

    _, noisy = luminance_fixture()
    noisy = noisy[:23, :29]
    settings = Adjustments(detail=strengths)
    framed = correction_renderer(noisy, settings)
    expected = apply_detail(noisy, settings.detail)
    for tile_size in (1, 17, 31, 256, 1024):
        actual = np.empty_like(expected)
        for rows, columns, tile in filtered_tiles(framed, settings.detail, tile_size=tile_size):
            assert max(tile.shape[:2]) <= 256
            actual[rows, columns] = tile
        np.testing.assert_array_equal(actual, expected)


def test_nonfinite_protection_preserves_finite_negative_hdr_without_unit_clipping():
    from raw_studio.imaging import render
    from raw_studio.single_frame import apply_detail

    source = np.array(
        [[[np.nan, np.inf, -np.inf], [0.3, 0.4, 0.5]], [[-2, 4, 16], [1e30, 2e30, 3e30]]],
        dtype=np.float32,
    )
    original = source.copy()
    settings = Adjustments(detail={"luminance": 100, "color": 100, "sharpening": 100})
    with np.errstate(all="raise"):
        filtered = apply_detail(source, settings.detail)
    assert np.isfinite(filtered).all()
    assert filtered[1, 0, 0] < 0 and filtered[1, 0, 2] > 1
    assert filtered[1, 1, 2] > 1e29
    with np.errstate(invalid="raise", over="raise"):
        assert render(source, settings).shape == source.shape
    np.testing.assert_array_equal(source, original)


@pytest.mark.parametrize("shape", [(1, 1, 3), (1, 19, 3), (21, 1, 3)])
def test_tiny_constant_negative_hdr_frames_have_no_filter_drift(shape):
    from raw_studio.single_frame import apply_detail

    source = np.broadcast_to(np.array([-0.1, 2, 17], np.float32), shape).copy()
    settings = Adjustments(detail={"luminance": 100, "color": 100, "sharpening": 100})
    np.testing.assert_allclose(apply_detail(source, settings.detail), source, rtol=2e-7)


@pytest.mark.parametrize("control", ["luminance", "color"])
def test_independent_strength_is_a_linear_blend_in_declared_space(control):
    from raw_studio.single_frame import apply_detail

    _truth, noisy = color_fixture()
    noisy += np.random.default_rng(1703).normal(0, 0.02, noisy.shape[:2])[..., None]
    source = expand(noisy)
    before = compressed(source)
    full = compressed(apply_detail(source, Adjustments(detail={control: 100}).detail))
    half = compressed(apply_detail(source, Adjustments(detail={control: 50}).detail))
    np.testing.assert_allclose(half, (before + full) / 2, atol=5e-15, rtol=0)
    if control == "luminance":
        np.testing.assert_allclose(
            full - luma(full)[..., None], before - luma(before)[..., None], atol=5e-15, rtol=0
        )
    else:
        np.testing.assert_allclose(luma(full), luma(before), atol=5e-15, rtol=0)
    assert apply_detail(source, Adjustments().detail) is source


def test_combined_filters_reduce_noise_and_retain_smooth_color_gradients():
    from raw_studio.imaging import render
    from raw_studio.single_frame import apply_detail

    truth, noisy = color_fixture()
    noisy += np.random.default_rng(1704).normal(0, 0.025, noisy.shape[:2])[..., None]
    settings = Adjustments(detail={"luminance": 100, "color": 100, "sharpening": 60})
    reference = render(expand(truth), Adjustments()).astype(float)
    before = render(expand(noisy), Adjustments()).astype(float)
    after = render(expand(noisy), settings).astype(float)
    flat = np.s_[8:80, 8:70]
    mse_before = np.mean((before[flat] - reference[flat]) ** 2)
    mse_after = np.mean((after[flat] - reference[flat]) ** 2)
    assert mse_after < 0.4 * mse_before
    x = np.linspace(0.15, 0.75, 160)
    gradient = np.broadcast_to(
        np.stack([x, x * 0.8 + 0.06, 0.7 - x * 0.3], axis=-1)[None], (48, 160, 3)
    ).copy()
    result = compressed(apply_detail(expand(gradient), settings.detail))
    max_gradient_error = np.max(np.abs(result[4:-4, 4:-4] - gradient[4:-4, 4:-4]))
    assert max_gradient_error < 2e-5
    print(
        {
            "combined_mse_before": mse_before,
            "combined_mse_after": mse_after,
            "smooth_gradient_max_error": max_gradient_error,
        }
    )


def test_sharpening_rejects_subthreshold_noise_and_has_finite_support():
    from raw_studio.single_frame import apply_detail

    rng = np.random.default_rng(1705)
    low_noise = 0.45 + rng.uniform(-0.001, 0.001, (31, 31, 1))
    low_noise = np.repeat(low_noise, 3, axis=2)
    source = expand(low_noise)
    np.testing.assert_allclose(
        apply_detail(source, Adjustments(detail={"sharpening": 100}).detail),
        source,
        atol=1e-15,
        rtol=0,
    )
    # A single changed pixel can only influence the declared composite radius3.
    flat = expand(np.full((31, 31, 3), 0.45))
    impulse = flat.copy()
    impulse[15, 15] *= 1.2
    settings = Adjustments(detail={"luminance": 100, "color": 100, "sharpening": 100})
    delta = apply_detail(impulse, settings.detail) - apply_detail(flat, settings.detail)
    delta[12:19, 12:19] = 0
    assert np.count_nonzero(delta) == 0


def test_maximum_float32_hdr_remains_finite_in_active_pipeline():
    from raw_studio.imaging import render
    from raw_studio.single_frame import apply_detail

    source = np.full((3, 3, 3), np.finfo(np.float32).max, np.float32)
    settings = Adjustments(
        detail={"luminance": 100, "color": 100, "sharpening": 100},
        tone_mapping="reinhard",
        exposure=4,
        white_balance_red=4,
    )
    with np.errstate(over="raise", invalid="raise"):
        assert np.isfinite(apply_detail(source, settings.detail)).all()
        assert np.all(render(source, settings) == 255)
