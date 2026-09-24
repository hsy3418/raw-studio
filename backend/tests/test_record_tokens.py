"""Incarnation fences supplement source generation and adjustment CAS."""

import pytest
from test_api import make_client, upload
from test_recently_removed import removal_request, remove


def mutate(client, image, endpoint, token):
    url = f"/api/images/{image['id']}"
    headers = {} if token is None else {"X-Record-Token": token}
    if endpoint == "review":
        return client.patch(url + "/review", json={"rating": 5}, headers=headers)
    if endpoint == "adjustments":
        return client.put(
            url + "/adjustments", json={**image["adjustments"], "exposure": 1}, headers=headers
        )
    return client.post(
        url + "/apply-edits",
        json={
            "expected_generation": (image.get("source") or {}).get("generation"),
            "expected_adjustments": image["adjustments"],
            "base_adjustments": image["adjustments"],
            "transfer": {
                "format": "raw-studio-edit-transfer",
                "version": 1,
                "categories": {"exposure": {"exposure": 1}},
            },
        },
        headers=headers,
    )


@pytest.mark.parametrize("endpoint", ["review", "adjustments", "apply-edits"])
def test_restored_record_rejects_stale_mutation_tokens_but_keeps_legacy(tmp_path, endpoint):
    client = make_client(tmp_path)
    image = upload(client).json()
    request = removal_request(image)
    assert remove(client, image, request).status_code == 200
    assert client.post(f"/api/removed-images/{request['removal_id']}/restore").status_code == 200
    restored = client.get(f"/api/images/{image['id']}").json()
    response = mutate(client, image, endpoint, request["expected_record_token"])
    assert response.status_code == 409, response.text
    assert response.json()["detail"]["code"] == "record_changed"
    assert client.get(f"/api/images/{image['id']}").json() == restored
    assert mutate(client, restored, endpoint, restored["record_token"]).status_code == 200
    latest = client.get(f"/api/images/{image['id']}").json()
    assert mutate(client, latest, endpoint, None).status_code == 200
    assert remove(client, image).status_code == 409


def test_token_helper_is_nullish_not_truthy():
    from raw_studio import storage

    helper = getattr(storage, "record_token", None)
    assert callable(helper), "Shared record_token helper is missing"
    assert helper({"id": "id"}) == "id"
    assert helper({"id": "id", "source": {"generation": "gen"}}) == "gen"
    assert helper({"id": "id", "record_token": "new", "source": {"generation": "gen"}}) == "new"
    assert helper({"id": "id", "record_token": None, "source": {"generation": "gen"}}) == "gen"
    assert helper({"id": "id", "record_token": "", "source": {"generation": "gen"}}) == ""


def test_thumbnail_key_fences_restored_incarnation(tmp_path):
    from raw_studio.thumbnails import cache_key

    client = make_client(tmp_path)
    image = upload(client).json()
    assert cache_key(image) != cache_key({**image, "record_token": "restored"})


def test_export_capture_rejects_stale_incarnation(tmp_path):
    from test_export_jobs import payload, wait_job

    client = make_client(tmp_path)
    image = upload(client).json()
    request = removal_request(image)
    assert remove(client, image, request).status_code == 200
    assert client.post(f"/api/removed-images/{request['removal_id']}/restore").status_code == 200
    export_request = payload(image)
    export_request["items"][0]["expected_record_token"] = image["id"]
    response = client.post("/api/export/jobs", json=export_request)
    assert response.status_code == 202, response.text
    job = wait_job(client, response.json()["id"])
    assert job["status"] == "failed"
    assert job["items"][0]["status"] == "failed"
    assert not job["items"][0].get("download_url")
    response = client.post(
        f"/api/images/{image['id']}/export",
        json={"format": "png", "adjustments": image["adjustments"]},
        headers={"X-Record-Token": image["id"]},
    )
    assert response.status_code == 409
