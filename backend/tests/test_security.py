import pytest
from test_api import image_bytes, make_client, upload


@pytest.mark.parametrize(
    "origin",
    [
        "https://evil.example",
        "null",
        "http://localhost.evil:8000",
        "http://localhost:1234",
        "http://127.0.0.1:8000/",
    ],
)
def test_hostile_origin_cannot_import(tmp_path, origin):
    client = make_client(tmp_path)
    response = client.post(
        "/api/images", headers={"Origin": origin}, files={"file": ("a.png", image_bytes())}
    )
    assert response.status_code == 403
    assert client.get("/api/images").json() == []


@pytest.mark.parametrize(
    "origin",
    [
        "http://localhost:8000",
        "http://127.0.0.1:8000",
        "http://localhost:5173",
        "http://127.0.0.1:5173",
    ],
)
def test_local_origin_is_accepted_without_permissive_cors(tmp_path, origin):
    response = make_client(tmp_path).post(
        "/api/images", headers={"Origin": origin}, files={"file": ("a.png", image_bytes())}
    )
    assert response.status_code == 201
    assert "access-control-allow-origin" not in response.headers


def test_host_header_rebinding_blocked(tmp_path):
    response = make_client(tmp_path).get("/api/health", headers={"Host": "evil.example"})
    assert response.status_code == 400


def test_upload_limit(tmp_path, monkeypatch):
    import raw_studio.app as module

    assert getattr(module, "MAX_UPLOAD_BYTES", None) == 64 * 1024 * 1024
    monkeypatch.setattr(module, "MAX_UPLOAD_BYTES", 64)
    response = upload(make_client(tmp_path), image_bytes())
    assert response.status_code == 413
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize("chunked", [False, True])
def test_request_body_limit_before_multipart_spooling(tmp_path, chunked):
    client = make_client(tmp_path)
    if chunked:

        def chunks():
            yield b'--boundary\r\nContent-Disposition: form-data; name="ignored"; filename="x.bin"\r\n\r\n'
            for _ in range(66):
                yield b"x" * (1024 * 1024)
            yield b'\r\n--boundary\r\nContent-Disposition: form-data; name="file"; filename="x.png"\r\n\r\n'
            yield image_bytes()
            yield b"\r\n--boundary--\r\n"

        response = client.post(
            "/api/images",
            content=chunks(),
            headers={
                "Content-Type": "multipart/form-data; boundary=boundary",
            },
        )
    else:
        response = client.post(
            "/api/images",
            content=b"x",
            headers={
                "Content-Length": str(66 * 1024 * 1024),
                "Content-Type": "multipart/form-data; boundary=boundary",
            },
        )
    assert response.status_code == 413
    assert list(tmp_path.iterdir()) == []


def test_pixel_limit_before_decode(tmp_path):
    import struct
    import zlib

    # Valid PNG header that advertises >50M pixels, without allocating that image.
    data = bytearray(image_bytes())
    data[16:24] = struct.pack(">II", 10000, 5001)
    data[29:33] = struct.pack(">I", zlib.crc32(data[12:29]))
    response = upload(make_client(tmp_path), bytes(data))
    assert response.status_code == 413
    assert list(tmp_path.iterdir()) == []
