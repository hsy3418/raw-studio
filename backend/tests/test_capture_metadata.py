"""Capture-time contract: generated EXIF JPEGs, not camera RAW fixtures."""

import math
from datetime import datetime

import pytest
from PIL import Image
from raw_studio import exposure
from raw_studio.storage import load_record
from test_api import image_bytes, make_client, upload


def capture_jpeg(tags):
    exif = Image.Exif()
    exif[34665] = {33434: 1 / 100, 33437: 4, 34855: 100, **tags}
    return image_bytes(format="JPEG", exif=exif)


def test_import_persists_capture_time_with_one_metadata_read(tmp_path, monkeypatch):
    original = capture_jpeg({36867: "2024:02:29 13:14:15"})
    reader = exposure.exifread.process_file
    reads = []

    def read_once(stream, **kwargs):
        reads.append(stream.name)
        return reader(stream, **kwargs)

    monkeypatch.setattr(exposure.exifread, "process_file", read_once)
    client = make_client(tmp_path)
    response = upload(client, original, "capture.jpg")
    assert response.status_code == 201, response.text
    record = response.json()
    assert record.get("captured_at") == "2024-02-29T13:14:15"
    assert len(reads) == 1
    assert record["exposure_ev"] == pytest.approx(math.log2(0.01 * 100 / 16))
    assert datetime.fromisoformat(record["created_at"]).tzinfo is not None
    assert record["created_at"] != record["captured_at"]
    folder = tmp_path / record["id"]
    assert load_record(folder) == record
    assert (folder / "original").read_bytes() == original
    saved = client.put(f"/api/images/{record['id']}/adjustments", json={"exposure": 1})
    assert saved.status_code == 200
    assert saved.json()["captured_at"] == record["captured_at"]
    assert make_client(tmp_path).get("/api/images").json() == [saved.json()]
    assert len(reads) == 1
    assert (folder / "original").read_bytes() == original


@pytest.mark.parametrize(
    "tags, expected",
    [
        ({"EXIF DateTimeDigitized": "2023:06:07 08:09:10"}, "2023-06-07T08:09:10"),
        (
            {
                "EXIF DateTimeOriginal": "2024:02:29 13:14:15",
                "EXIF DateTimeDigitized": "2023:06:07 08:09:10",
            },
            "2024-02-29T13:14:15",
        ),
        ({"EXIF DateTimeOriginal": "", "EXIF DateTimeDigitized": "2023:06:07 08:09:10"}, None),
        ({"EXIF DateTimeOriginal": None, "EXIF DateTimeDigitized": "2023:06:07 08:09:10"}, None),
        ({"EXIF DateTimeOriginal": "bad", "EXIF DateTimeDigitized": "2023:06:07 08:09:10"}, None),
        ({"Image DateTime": "2024:02:29 13:14:15"}, None),
        ({}, None),
    ],
)
def test_capture_date_source_priority(tags, expected):
    assert exposure.captured_at(tags) == expected


@pytest.mark.parametrize(
    "value",
    [
        "2024:2:29 13:14:15",
        "2024:02:9 13:14:15",
        "2024:02:29 3:14:15",
        "2024:02:29 13:4:15",
        "2024:02:29 13:14:5",
        "2024:02:29\t13:14:15",
        "2024:02:29  13:14:15",
        "２０２４:02:29 13:14:15",
        "2024-02-29T13:14:15",
        "2024:02:29 13:14:15+01:00",
        "2024:02:29 13:14:15.1",
        " 2024:02:29 13:14:15",
        "2024:02:29 13:14:15 ",
        "2024:02:29 13:14:15\n",
        "2024:02:29 13:14:15\x00",
        "2023:02:29 13:14:15",
        "2024:04:31 13:14:15",
        "2024:00:01 00:00:00",
        "2024:13:01 00:00:00",
        "0000:01:01 00:00:00",
        "2024:01:00 00:00:00",
        "2024:02:29 24:00:00",
        "2024:02:29 13:60:00",
        "2024:02:29 13:14:60",
        "",
        "    :  :     :  :  ",
        None,
        20240229,
    ],
)
def test_capture_date_rejects_malformed_values(value):
    assert exposure.captured_at({"EXIF DateTimeOriginal": value}) is None


@pytest.mark.parametrize("source", ["Original", "Digitized"])
@pytest.mark.parametrize("offset", ["+05:30", "-07:00", "+00:00", "+14:00", "-12:00"])
def test_capture_date_uses_only_matching_offset(source, offset):
    other = "Digitized" if source == "Original" else "Original"
    tags = {
        f"EXIF DateTime{source}": "2024:02:29 13:14:15",
        f"EXIF OffsetTime{source}": offset,
        f"EXIF OffsetTime{other}": "+03:00",
        "EXIF OffsetTime": "+04:00",
    }
    assert exposure.captured_at(tags) == f"2024-02-29T13:14:15{offset}"
    del tags[f"EXIF OffsetTime{source}"]
    assert exposure.captured_at(tags) == "2024-02-29T13:14:15"


@pytest.mark.parametrize(
    "offset",
    [
        None,
        "",
        "Z",
        "UTC",
        "+5:30",
        "+0530",
        "05:30",
        "+24:00",
        "-24:00",
        "+01:60",
        "+99:99",
        "+01:00:30",
        "+01:00\n",
        " +01:00",
        "+01:00 ",
        "+０１:00",
        530,
    ],
)
def test_invalid_capture_offset_retains_camera_wall_clock(offset):
    tags = {"EXIF DateTimeOriginal": "2024:02:29 13:14:15", "EXIF OffsetTimeOriginal": offset}
    assert exposure.captured_at(tags) == "2024-02-29T13:14:15"


@pytest.mark.parametrize(
    "tags, expected",
    [
        ({36867: "2024:02:29 13:14:15", 36881: "+05:30"}, "2024-02-29T13:14:15+05:30"),
        ({36868: "2023:06:07 08:09:10", 36882: "-07:00"}, "2023-06-07T08:09:10-07:00"),
    ],
)
def test_import_persists_real_exif_matching_offsets(tmp_path, tags, expected):
    original = capture_jpeg(tags)
    response = upload(make_client(tmp_path), original, "offset.jpg")
    assert response.status_code == 201, response.text
    record = response.json()
    assert record["captured_at"] == expected
    assert load_record(tmp_path / record["id"])["captured_at"] == expected
    assert (tmp_path / record["id"] / "original").read_bytes() == original


@pytest.mark.parametrize(
    "tags",
    [
        {},
        {306: "2024:02:29 13:14:15"},
        {36867: "2023:02:29 13:14:15", 36868: "2024:02:29 13:14:15"},
        {36867: "", 36868: "2024:02:29 13:14:15"},
        {36867: "2024:2:29 13:14:15"},
        {36868: "2024:02:29 25:14:15"},
    ],
)
def test_import_missing_or_invalid_capture_persists_null_without_losing_ev(tmp_path, tags):
    response = upload(make_client(tmp_path), capture_jpeg(tags), "invalid.jpg")
    assert response.status_code == 201, response.text
    record = response.json()
    assert record["captured_at"] is None
    assert record["exposure_ev"] == pytest.approx(math.log2(0.01 * 100 / 16))
    assert load_record(tmp_path / record["id"])["captured_at"] is None


def test_import_without_exif_persists_null_capture(tmp_path):
    response = upload(make_client(tmp_path))
    assert response.status_code == 201
    assert response.json()["captured_at"] is None
    assert response.json()["exposure_ev"] is None


@pytest.mark.parametrize("error", [OSError, ValueError, TypeError, IndexError, OverflowError])
def test_unreadable_exif_returns_null_capture(tmp_path, monkeypatch, error):
    original = tmp_path / "original"
    original.write_bytes(b"unreadable metadata")

    def unreadable(*args, **kwargs):
        raise error("unreadable EXIF")

    monkeypatch.setattr(exposure.exifread, "process_file", unreadable)
    assert exposure.capture_metadata(original) == {"captured_at": None, "exposure_ev": None}
