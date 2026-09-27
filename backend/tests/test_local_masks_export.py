"""Snapshot compatibility keeps new masks strict without breaking old exports."""
import copy
from uuid import uuid4

import pytest
from pydantic import ValidationError
from raw_studio.export_models import ExportTarget
from raw_studio.models import Adjustments
from test_local_masks import mask


def target(adjustments):
    return {"image_id": str(uuid4()), "expected_generation": None,
            "adjustments": adjustments, "edit_source": "current"}


def test_legacy_complete_export_snapshot_hydrates_only_absent_mask_group():
    legacy = Adjustments().model_dump()
    legacy.pop("local_masks")
    original = copy.deepcopy(legacy)
    validated = ExportTarget.model_validate(target(legacy))
    assert validated.adjustments.local_masks.model_dump() == {"version": 1, "items": []}
    assert legacy == original


@pytest.mark.parametrize("malformation", ["missing_name", "missing_enabled", "boolean_coordinate", "unknown_field"])
def test_nonempty_mask_snapshot_still_validates_every_required_field(malformation):
    item = mask()
    if malformation == "missing_name":
        item.pop("name")
    elif malformation == "missing_enabled":
        item.pop("enabled")
    elif malformation == "boolean_coordinate":
        item["start"]["x"] = True
    else:
        item["arbitrary"] = "not supported"
    values = Adjustments().model_dump()
    values["local_masks"]["items"] = [item]
    with pytest.raises(ValidationError):
        ExportTarget.model_validate(target(values))


@pytest.mark.parametrize("field", ["exposure", "curve", "frame", "detail"])
def test_legacy_export_exception_does_not_relax_other_complete_fields(field):
    values = Adjustments().model_dump()
    values.pop("local_masks")
    values.pop(field)
    with pytest.raises(ValidationError):
        ExportTarget.model_validate(target(values))


@pytest.mark.parametrize("changed", [False, True])
def test_saved_nonempty_masks_export_only_the_matching_capture(tmp_path, changed):
    from io import BytesIO

    import numpy as np
    from PIL import Image
    from test_api import make_client, upload
    from test_detail_api import export_pixels
    from test_export_jobs import payload, wait_job
    from test_local_masks import settings

    client = make_client(tmp_path)
    record = upload(client).json()
    url = f"/api/images/{record['id']}"
    edits = settings(mask(exposure=-2)).model_dump()
    response = client.put(url + "/adjustments", json=edits)
    assert response.status_code == 200
    capture = response.json()
    expected = export_pixels(client, record["id"], edits)
    request = payload(capture)
    request["items"][0]["edit_source"] = "saved"
    if changed:
        newer = copy.deepcopy(edits)
        newer["local_masks"]["items"][0]["exposure"] = 1
        assert client.put(url + "/adjustments", json=newer).status_code == 200
    admitted = client.post("/api/export/jobs", json=request)
    assert admitted.status_code == 202, admitted.text
    job = wait_job(client, admitted.json()["id"])
    if changed:
        assert job["status"] == "failed"
        assert job["items"][0]["status"] == "failed"
        assert not job["items"][0].get("download_url")
        assert client.get(url).json()["adjustments"] == newer
    else:
        assert job["status"] == "succeeded"
        downloaded = client.get(job["items"][0]["download_url"])
        assert downloaded.status_code == 200
        np.testing.assert_array_equal(np.asarray(Image.open(BytesIO(downloaded.content))), expected)
        assert client.get(url).json()["adjustments"] == edits
