from fastapi.testclient import TestClient


def test_serves_built_frontend_without_masking_api_errors(tmp_path, monkeypatch):
    import raw_studio.app as module

    dist = tmp_path / "frontend" / "dist"
    dist.mkdir(parents=True)
    (dist / "index.html").write_text("<html>RAW Studio built UI</html>")
    (dist / "assets").mkdir()
    (dist / "assets" / "app.js").write_text("/* built JavaScript */")
    # An API-looking file must never turn an unknown endpoint into a success.
    (dist / "api").mkdir()
    (dist / "api" / "unknown").write_text("not an API")
    monkeypatch.setattr(module, "ROOT", tmp_path)
    client = TestClient(module.create_app(tmp_path / "data"), base_url="http://127.0.0.1:8000")
    assert client.get("/").status_code == 200
    assert "RAW Studio built UI" in client.get("/").text
    assert client.get("/assets/app.js").status_code == 200
    response = client.get("/api/unknown")
    assert response.status_code == 404
    assert "text/html" not in response.headers["content-type"]
    assert client.get("/api/health").json()["status"] == "ok"
    assert not (tmp_path / "data").exists()  # Opening the UI never writes state.
