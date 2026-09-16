"""Full-pipeline WB/tone checks; synthetic targets and explicitly scoped real RAW."""

import asyncio
import hashlib
import json
import threading
from pathlib import Path

import anyio
import httpx
import numpy as np
import pytest
import tifffile
from raw_studio.frame import FrameRenderer
from raw_studio.imaging import preview_payload
from raw_studio.models import Adjustments, Frame
from raw_studio.storage import save_record
from test_api import make_client, upload
from test_detail_api import export_pixels, region_pixels
from test_white_balance_api import cast_bytes


@pytest.mark.parametrize('body', [
    {}, {'frame': {}, 'x': True, 'y': .5}, {'frame': {}, 'x': '0.5', 'y': .5},
    {'frame': {}, 'x': -0.001, 'y': .5}, {'frame': {}, 'x': 1, 'y': .5},
    {'frame': {}, 'x': .5, 'y': 1}, {'frame': {}, 'x': .5, 'y': float('nan')},
    {'frame': {}, 'x': float('inf'), 'y': .5},
    {'frame': {'rotation': 45}, 'x': .5, 'y': .5},
    {'frame': {}, 'x': .5, 'y': .5, 'adjustments': {}},
])
def test_invalid_sampler_requests_are_read_only_and_no_store(tmp_path, body):
    client = make_client(tmp_path)
    image = upload(client, cast_bytes()).json()
    metadata = tmp_path / image['id'] / 'metadata.json'
    before = metadata.read_bytes()
    response = client.post(f"/api/images/{image['id']}/white-balance", content=json.dumps(body), headers={'content-type': 'application/json'})
    assert response.status_code == 422, response.text
    assert response.headers['cache-control'] == 'no-store'
    assert str(tmp_path) not in response.text
    assert metadata.read_bytes() == before


@pytest.mark.parametrize('kind', ['original', 'hdr', 'focus', 'noise'])
@pytest.mark.parametrize('frame', [
    {'rotation': 90, 'crop': {'x': .1, 'y': .2, 'width': .7, 'height': .6}},
    {'rotation': 270, 'flip_horizontal': True, 'flip_vertical': True},
    {'straighten': 8.5, 'crop': {'x': .05, 'y': .1, 'width': .8, 'height': .7}},
])
def test_framed_sampler_uses_linear_base_and_new_edits_match_detail_export(tmp_path, kind, frame):
    client = make_client(tmp_path)
    image = upload(client, cast_bytes((200, 160))).json()
    folder = tmp_path / image['id']
    linear = client.app.state.source_cache.load(image['id'], folder / 'original', False).copy()
    if kind != 'original':
        yy, xx = np.indices(linear.shape[:2])
        linear = np.stack([.1 + xx / 2000, .2 + yy / 2000, .25 + (xx + yy) / 4000], axis=-1).astype(np.float32)
        tifffile.imwrite(folder / 'master.tif', linear, photometric='rgb')
        image['kind'] = kind
        save_record(folder, image)
    source = folder / ('original' if kind == 'original' else 'master.tif')
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    framed = FrameRenderer(linear, Frame(**frame))
    full_linear = np.empty((framed.height, framed.width, 3), dtype=np.float32)
    for rows, columns, tile in framed.tiles():
        full_linear[rows, columns] = tile
    x, y = int(.45 * framed.output_width), int(.55 * framed.output_height)
    mean = full_linear[y - 4:y + 5, x - 4:x + 5].mean(axis=(0, 1), dtype=np.float64)
    response = client.post(f"/api/images/{image['id']}/white-balance", json={'frame': frame, 'x': .45, 'y': .55})
    assert response.status_code == 200, response.text
    sample = response.json()
    np.testing.assert_allclose(sample['sample_rgb'], mean, rtol=1e-6)
    edits = {**image['adjustments'], 'frame': frame, 'white_balance_red': sample['white_balance_red'], 'white_balance_blue': sample['white_balance_blue'], 'highlights': -43, 'shadows': 38, 'exposure': .2}
    assert client.put(f"/api/images/{image['id']}/adjustments", json=edits).status_code == 200
    full = export_pixels(client, image['id'], edits)
    detail = client.post(f"/api/images/{image['id']}/detail", json={'adjustments': edits, 'x': 8, 'y': 9, 'width': 32, 'height': 24})
    assert detail.status_code == 200, detail.text
    np.testing.assert_array_equal(region_pixels(detail.json()), full[9:33, 8:40])
    # Same-resolution small fixture preview matches the same render up to JPEG loss.
    preview = preview_payload(linear, Adjustments(**edits))
    import base64
    from io import BytesIO

    from PIL import Image
    shown = np.asarray(Image.open(BytesIO(base64.b64decode(preview['image'].split(',')[1]))))
    assert shown.shape == full.shape
    assert np.abs(shown.astype(float) - full).mean() < 2
    assert hashlib.sha256(source.read_bytes()).hexdigest() == digest


def test_legacy_wb_defaults_hydrate_without_rewriting_catalog(tmp_path):
    client = make_client(tmp_path)
    image = upload(client, cast_bytes()).json()
    metadata = tmp_path / image['id'] / 'metadata.json'
    record = json.loads(metadata.read_text())
    for key in ('white_balance_red', 'white_balance_blue', 'highlights', 'shadows'):
        record['adjustments'].pop(key)
    metadata.write_text(json.dumps(record))
    before = metadata.read_bytes()
    hydrated = client.get('/api/images').json()[0]['adjustments']
    assert hydrated['white_balance_red'] == hydrated['white_balance_blue'] == 1
    assert hydrated['highlights'] == hydrated['shadows'] == 0
    assert metadata.read_bytes() == before


def test_sampler_cancellation_retains_shared_native_slot_and_recovers(tmp_path, monkeypatch):
    import raw_studio.app as module
    client = make_client(tmp_path)
    image = upload(client, cast_bytes()).json()
    url = f"/api/images/{image['id']}"
    entered, release = threading.Event(), threading.Event()
    original = module.white_balance_payload

    def held(*args):
        entered.set()
        assert release.wait(10)
        return original(*args)

    monkeypatch.setattr(module, 'white_balance_payload', held)

    async def scenario():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=client.app), base_url='http://127.0.0.1:8000') as http:
            task = asyncio.create_task(http.post(url + '/white-balance', json={'frame': {}, 'x': .5, 'y': .5}))
            try:
                with anyio.fail_after(3):
                    while not entered.is_set():
                        await anyio.sleep(.01)
                task.cancel()
                for _ in range(5):
                    await asyncio.sleep(0)
                assert module.HEAVY_LOCK.locked()
                assert not task.done()
                for endpoint, body in [('detail', {'width': 10, 'height': 10}), ('white-balance', {'frame': {}, 'x': .5, 'y': .5})]:
                    response = await http.post(url + '/' + endpoint, json=body)
                    assert response.status_code == 409
                    assert response.headers['cache-control'] == 'no-store'
                assert (await http.get('/api/images')).status_code == 200
            finally:
                release.set()
                await asyncio.wait_for(asyncio.gather(task, return_exceptions=True), 5)
            assert not module.HEAVY_LOCK.locked()
            assert (await http.post(url + '/white-balance', json={'frame': {}, 'x': .5, 'y': .5})).status_code == 200
    anyio.run(scenario)


def test_actual_canon_sampler_tones_and_detail_export_preserve_original(tmp_path):
    # An arbitrary suitable scene patch exercises mathematics, not calibrated neutral truth.
    from fastapi import HTTPException
    from raw_studio.models import WhiteBalanceRequest
    from raw_studio.white_balance import white_balance_payload
    source = Path(__file__).parents[2] / 'test-data/cr2/single/1P5A4470.CR2'
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    client = make_client(tmp_path)
    with source.open('rb') as stream:
        response = client.post('/api/images', files={'file': (source.name, stream, 'application/octet-stream')})
    assert response.status_code == 201, response.text
    image = response.json()
    folder = tmp_path / image['id']
    linear = client.app.state.source_cache.load(image['id'], folder / 'original', True)
    chosen = None
    for y in np.linspace(.1, .9, 20):
        for x in np.linspace(.1, .9, 20):
            try:
                chosen = {'frame': {}, 'x': float(x), 'y': float(y)}
                white_balance_payload(linear, WhiteBalanceRequest(**chosen), image)
                break
            except HTTPException:
                chosen = None
        if chosen:
            break
    assert chosen is not None, 'fixture must contain a smooth, nonclipped usable patch'
    response = client.post(f"/api/images/{image['id']}/white-balance", json=chosen)
    assert response.status_code == 200, response.text
    sample = response.json()
    corrected = np.array(sample['sample_rgb']) * [sample['white_balance_red'], 1, sample['white_balance_blue']]
    np.testing.assert_allclose(corrected, np.repeat(corrected[1], 3), rtol=1e-6)
    edits = {**image['adjustments'], 'white_balance_red': sample['white_balance_red'], 'white_balance_blue': sample['white_balance_blue'], 'highlights': -40, 'shadows': 35}
    full = export_pixels(client, image['id'], edits)
    detail = client.post(f"/api/images/{image['id']}/detail", json={'adjustments': edits, 'x': 80, 'y': 90, 'width': 64, 'height': 48})
    assert detail.status_code == 200
    np.testing.assert_array_equal(region_pixels(detail.json()), full[90:138, 80:144])
    assert hashlib.sha256((folder / 'original').read_bytes()).hexdigest() == digest
    assert hashlib.sha256(source.read_bytes()).hexdigest() == digest
