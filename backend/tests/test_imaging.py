import numpy as np
import pytest
from raw_studio.imaging import render, srgb_to_linear
from raw_studio.models import Adjustments


@pytest.mark.parametrize(
    ("settings", "expected"),
    [
        ({"exposure": 1}, [90, 176, 255]),
        ({"contrast": 50}, [16, 128, 241]),
        ({"temperature": 100}, [77, 128, 154]),
        ({"tint": 100}, [70, 102, 211]),
        ({"saturation": -100}, [119, 119, 119]),
        ({"black_point": 0.1, "white_point": 0.9}, [48, 128, 208]),
        ({"gamma": 2}, [128, 181, 221]),
        ({"curve": [{"x": 0, "y": 0}, {"x": 1, "y": 0.5}]}, [32, 64, 96]),
    ],
)
def test_adjustments_have_mathematical_effect(settings, expected):
    linear = srgb_to_linear(np.array([[[64, 128, 192]]], dtype=np.uint8))
    output = render(linear, Adjustments(**settings))[0, 0]
    assert np.max(np.abs(output.astype(int) - np.array(expected))) <= 1
