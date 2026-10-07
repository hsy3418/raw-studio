"""Independent Fraction oracle for the frozen fixture and optional port results.
Run: python3 verify_exact.py [path/to/port-results.json]
Offline first-invalid-prefix partition, not the online BigInt implementation.
"""
import json
import sys
from fractions import Fraction as F
from pathlib import Path
cases = json.loads(Path(__file__).with_name('oracle-cases.json').read_text())
vertex_tests = 0

def quantize(value):
    exact = F.from_float(float(value)) * 1000000
    return (2 * exact.numerator + exact.denominator) // (2 * exact.denominator)

def qpoint(p):
    return {k: quantize(p[k]) for k in ('x', 'y')}

def metric(p, o):
    return F(p['x'] * o['width'], 1000000), F(p['y'] * o['height'], 1000000)

def dist2(p, a, b):
    ux, uy = b[0]-a[0], b[1]-a[1]
    length = ux*ux+uy*uy
    t = F(0) if not length else ((p[0]-a[0])*ux+(p[1]-a[1])*uy)/length
    t = min(F(1), max(F(0), t))
    return (p[0]-(a[0]+t*ux))**2+(p[1]-(a[1]+t*uy))**2

def oracle(case):
    global vertex_tests
    o = case['options']
    points = []
    for raw in case['samples']:
        p = qpoint(raw)
        if not points or p != points[-1]:
            points.append(p)
    budget = 64-o.get('committedVertices', 0)
    if not points or budget == 0 or o.get('committedStrokes', 0) == 32:
        return []
    mapped = [metric(p, o) for p in points]
    eps2 = (F(str(o['radius']))*max(o['width'], o['height'])/50)**2
    out = [points[0]]
    a = 0
    while a < len(points)-1:
        chosen = None
        for end in range(a+1, min(len(points), a+o['maxPending']+1)):
            distances = [dist2(mapped[j], mapped[a], mapped[end]) for j in range(a+1, end)]
            vertex_tests += len(distances)
            if any(d > eps2 for d in distances):
                break
            chosen = end
        assert chosen is not None
        out.append(points[chosen])
        if len(out) > budget:
            return []
        a = chosen
    return out

port = json.loads(Path(sys.argv[1]).read_text()) if len(sys.argv)>1 else None
assert len(cases) == 39
certified_vertices = quantization_cases = 0
if port:
    assert len(port['results']) == len(cases)
for i, case in enumerate(cases):
    expected = oracle(case)
    assert expected == case['expected'], case['name']
    if port:
        row = port['results'][i]
        assert row['name'] == case['name']
        result = row['result']
        assert result['points'] == expected and result['accepted'] == bool(expected)
        indices = result['retainedSampleIndices']
        assert [qpoint(case['samples'][j]) for j in indices] == expected
        for a, b in zip(indices, indices[1:]):
            assert a < b
            o = case['options']
            eps2 = (F(str(o['radius']))*max(o['width'],o['height'])/50)**2
            pa, pb = metric(qpoint(case['samples'][a]),o), metric(qpoint(case['samples'][b]),o)
            for raw in case['samples'][a:b+1]:
                assert dist2(metric(qpoint(raw),o),pa,pb) <= eps2
                certified_vertices += 1
if port:
    for row in port['quantization']:
        assert row['actual'] == quantize(row['value']), row
        quantization_cases += 1
print(json.dumps({'status':'PASS','exactFractionOracleCases':len(cases),'exactDistanceTests':vertex_tests,'portCertifiedIntervalVertices':certified_vertices,'exactIEEEQuantizationCases':quantization_cases},indent=2))
