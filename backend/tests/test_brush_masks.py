"""Analytic source-space brush tracer and admission regression tests."""
import pytest
from pydantic import ValidationError
from uuid import uuid4
import numpy as np
from raw_studio.models import Adjustments
from raw_studio.imaging import correction_renderer, render, render_region
from raw_studio.local_masks import exposure_multiplier


def stroke(points=None, **changes):
    return dict(operation='add', radius=.1, feather=.5, points=points or [dict(x=200000,y=500000),dict(x=800000,y=500000)]) | changes


def brush(strokes=None, **changes):
    return dict(id=str(uuid4()),name='Brush',kind='brush',enabled=True,inverted=False,exposure=1,strokes=[stroke()] if strokes is None else strokes) | changes


def settings(*items, **changes):
    return Adjustments(local_masks=dict(version=1,items=list(items)),**changes)


@pytest.mark.parametrize('count,points',[(2,33),(3,22),(8,9)])
def test_aggregate_vertex_budget_counts_disabled_masks(count,points):
    with pytest.raises(ValidationError,match='64'):
        settings(*[brush([stroke(points=[dict(x=500000,y=500000)]*points)],enabled=False) for _ in range(count)])


def test_aggregate_stroke_budget():
    with pytest.raises(ValidationError,match='32'):
        settings(brush([stroke(points=[dict(x=1,y=1)])]*17),brush([stroke(points=[dict(x=1,y=1)])]*16))


def test_ordered_eraser_maxes_segments_before_composing_and_empty_invert_is_safe():
    source=np.zeros((5,10,3),np.float32)
    # At (.45,.5), dot distance .075 of width => half coverage.
    dot=[dict(x=525000,y=500000)]
    erased=stroke(points=dot*4,operation='erase')
    item=brush([stroke(feather=0),erased])
    edits=settings(item);framed=correction_renderer(source,edits)
    gain=lambda value: exposure_multiplier(framed,settings(value).local_masks,slice(0,5),slice(0,10))
    assert gain(item)[2,4] == __import__('pytest').approx(2**.5)
    assert gain(item | {'strokes':list(reversed(item['strokes']))})[2,4] == 2
    assert gain(item | {'inverted':True})[2,4] == __import__('pytest').approx(2**.5)
    assert gain(brush([],inverted=True)) is None


@pytest.mark.parametrize('field,value', [('radius',0),('radius',.10001),('radius',True),('radius','0.01'),('feather',-.01),('feather',1.01),('feather',float('nan')),('operation','flow'),('points',[]),('points',[{'x':True,'y':0}]),('points',[{'x':.5,'y':0}]),('points',[{'x':1000001,'y':0}]),('points',[{'x':0,'y':0,'pressure':1}])])
def test_rejects_malformed_brush_stroke(field,value):
    with pytest.raises(ValidationError):
        settings(brush([stroke() | {field:value}]))


@pytest.mark.parametrize('field',['operation','radius','feather','points'])
def test_every_stroke_field_required(field):
    s=stroke();del s[field]
    with pytest.raises(ValidationError): settings(brush([s]))


@pytest.mark.parametrize('rotation',[0,90,180,270])
@pytest.mark.parametrize('feather',[0,.5,1])
def test_brush_scalar_oracle_frame_and_partition_invariance(rotation,feather):
    import math
    source=np.full((35,57,3),.1,np.float32)
    item=brush([stroke(points=[dict(x=100000,y=100000),dict(x=850000,y=700000),dict(x=850000,y=700000)],feather=feather),stroke(points=[dict(x=400000,y=300000)],operation='erase',feather=.7)],inverted=True)
    edits=settings(item,frame=dict(rotation=rotation,straighten=11,flip_horizontal=True,crop=dict(x=.1,y=.1,width=.8,height=.8)))
    framed=correction_renderer(source,edits,full_size=(570,350))
    full=render(source,edits,full_size=(570,350)); assembled=np.empty_like(full)
    for rr,cc,_ in framed.tiles(13):
        gain=exposure_multiplier(framed,edits.local_masks,rr,cc)
        for i,j in [(rr.start,cc.start),(rr.stop-1,cc.stop-1)]:
            x,y=framed.output_to_source((j+.5)*framed.output_width/framed.width,(i+.5)*framed.output_height/framed.height)
            weight=0
            for s in item['strokes']:
                points=[(p['x']/1e6*570,p['y']/1e6*350) for p in s['points']];coverage=0;r=s['radius']*570
                for a,b in zip(points,points[1:] or points):
                    dx,dy=b[0]-a[0],b[1]-a[1];length=dx*dx+dy*dy
                    t=max(0,min(1,((x-a[0])*dx+(y-a[1])*dy)/length)) if length else 0
                    distance=math.hypot(x-a[0]-t*dx,y-a[1]-t*dy)
                    c=float(distance<=r) if s['feather']==0 else max(0,min(1,(r-distance)/(r*s['feather'])))
                    coverage=max(coverage,c)
                weight=weight*(1-coverage) if s['operation']=='erase' else max(weight,coverage)
            assert gain[i-rr.start,j-cc.start]==pytest.approx(2**(1-weight),rel=1e-13)
        assembled[rr,cc]=render_region(framed,edits,cc.start,rr.start,cc.stop-cc.start,rr.stop-rr.start)
    np.testing.assert_array_equal(assembled,full)


def test_empty_brush_stays_on_legacy_path_even_inverted(monkeypatch):
    from raw_studio.frame import FrameRenderer
    source=np.full((5,7,3),.1,np.float32);baseline=render(source,Adjustments())
    def forbidden(*args):raise AssertionError('Empty brush must not allocate mask coordinates')
    monkeypatch.setattr(FrameRenderer,'output_to_source',forbidden)
    np.testing.assert_array_equal(render(source,settings(brush([],inverted=True))),baseline)


@pytest.mark.parametrize('feather', [5e-324, 1e-310, 1e-100, .5, 1., 0.])
@pytest.mark.parametrize('inverted', [False, True])
def test_extreme_feather_is_finite_at_every_pixel_and_exact_support(feather, inverted):
    source = np.full((8, 8, 3), .1, np.float32)
    item = brush([stroke(points=[dict(x=500000, y=562500)], radius=.0625, feather=feather)], inverted=inverted)
    edits = Adjustments.model_validate_json(settings(item).model_dump_json())
    framed = correction_renderer(source, edits)
    gains = exposure_multiplier(framed, edits.local_masks, slice(0, 8), slice(0, 8))
    assert np.isfinite(gains).all()
    # All pixel centers are outside or exactly on support; positive feather has
    # zero edge coverage, while feather=0 deliberately includes the boundary.
    expected = np.full((8, 8), 2. if inverted else 1.)
    if feather == 0:
        expected[4, 3:5] = 1. if inverted else 2.
    np.testing.assert_array_equal(gains, expected)
    np.testing.assert_array_equal(render(source, edits), render(source * expected[..., None], Adjustments()))
    from raw_studio.local_masks import brush_weight
    distance = np.array([0., .03125, np.nextafter(.0625, 0), .0625, np.nextafter(.0625, 1), 1.])
    actual = brush_weight(edits.local_masks.items[0], .5 + distance, np.full(6, .5625), 1, 1)
    assert np.isfinite(actual).all()
    assert ((actual >= 0) & (actual <= 1)).all()
    assert actual[0] == (0 if inverted else 1)
    assert actual[3] == (int(not inverted) if feather == 0 else int(inverted))


def test_brush_stroke_renders_capsule_and_roundtrips():
    source=np.full((25,50,3),.1,np.float32)
    item=brush(); edits=settings(item)
    assert edits.model_dump()['local_masks']['items']==[item]
    framed=correction_renderer(source,edits)
    y,x=np.mgrid[:25,:50];x=x+.5;y=y+.5
    distance=np.hypot(x-np.clip(x,10,40),y-12.5)
    weight=np.clip((5-distance)/2.5,0,1)
    gain=exposure_multiplier(framed,edits.local_masks,slice(0,25),slice(0,50))
    np.testing.assert_allclose(gain,2**weight,rtol=1e-14)
    np.testing.assert_array_equal(render(source,edits),render(source*gain[...,None],Adjustments()))
