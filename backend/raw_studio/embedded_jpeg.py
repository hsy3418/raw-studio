"""Conservative embedded-JPEG discovery, never LibRaw thumbnail extraction.

Scan the held read-only source (at most 64 MiB) instead of trusting TIFF/RAW
thumbnail offsets or allocating native bitmaps. Keep only the largest supported
8-bit, one/three-component DCT JPEG, copying at most the caller's 16 MiB bound.
Validate every SOF, segment extent and complete scan/EOI framing before Pillow.
Lossless sensor JPEGs, DNL, hierarchical frames and bitmap previews are unsupported.

SOI discovery is one monotonic source scan. All candidates share marker/fill,
header-byte and entropy-search budgets; malformed candidates cannot reset them.
This is framing validation, not entropy decoding: Pillow still rejects corrupt
compressed pixels, within the already checked dimensions and encoded-byte bound.
"""

import os
import re

from fastapi import HTTPException

from .sources import MAX_SOURCE_BYTES

MAX_CANDIDATES = 32
MAX_MARKERS = 4096
MAX_HEADER_BYTES = 2 * 1024 * 1024
MAX_SCAN_BYTES = 64 * 1024 * 1024

# Search entropy-coded bytes in C, ignoring byte-stuffed FF00 pairs.
ENTROPY_MARKER = re.compile(b"\xff[^\x00]")


def jpeg_extent(data, start, max_bytes, check_size, budget):
    """Validate marker framing and SOF before copying or decoding pixels."""
    limit = min(len(data), start + max_bytes)
    position = start + 2
    dimensions = None
    components = 0
    scanned = entropy = False
    while position < limit:
        budget["markers"] -= 1
        if budget["markers"] < 0:
            raise HTTPException(413, "Embedded preview exceeds the marker limit")
        if entropy:
            scan_end = min(limit, position + budget["scan"])
            match = ENTROPY_MARKER.search(data, position, scan_end)
            budget["scan"] -= (match.end() if match else scan_end) - position
            if match is None:
                if scan_end < limit:
                    raise HTTPException(413, "Embedded preview exceeds the scan byte limit")
                break
            position = match.start()
        if data[position] != 255 or position + 1 >= limit:
            raise ValueError("Malformed JPEG marker")
        position += 1
        while position < limit and data[position] == 255:
            budget["markers"] -= 1
            if budget["markers"] < 0:
                raise HTTPException(413, "Embedded preview exceeds the marker limit")
            position += 1
        if position >= limit:
            break
        marker = data[position]
        position += 1
        if entropy and 0xD0 <= marker <= 0xD7:
            continue
        entropy = False
        if marker == 0xD9:
            if dimensions is None or not scanned:
                raise ValueError("Missing JPEG frame or scan")
            return position, dimensions
        if marker not in {0xC0, 0xC1, 0xC2, 0xC4, 0xDA, 0xDB, 0xDD, 0xFE} and not (
            0xE0 <= marker <= 0xEF
        ):
            # Includes lossless RAW sensor JPEGs, DNL and hierarchical frames.
            raise ValueError("Unsupported JPEG marker")
        if position + 2 > limit:
            break
        length = int.from_bytes(data[position : position + 2], "big")
        end = position + length
        if end > start + max_bytes:
            raise HTTPException(413, "Embedded preview exceeds the byte limit")
        if length < 2 or end > limit:
            raise ValueError("Truncated JPEG segment")
        budget["headers"] -= length + 2
        if budget["headers"] < 0:
            raise HTTPException(413, "Embedded preview exceeds the header byte limit")
        if marker in {0xC0, 0xC1, 0xC2}:
            if dimensions is not None or length < 8:
                raise ValueError("Invalid JPEG frame")
            components = data[position + 7]
            if data[position + 2] != 8 or components not in {1, 3} or length != 8 + 3 * components:
                raise ValueError("Unsupported JPEG frame")
            height = int.from_bytes(data[position + 3 : position + 5], "big")
            width = int.from_bytes(data[position + 5 : position + 7], "big")
            check_size(width, height)
            dimensions = (width, height)
        if marker == 0xDA:
            if dimensions is None or length < 6:
                raise ValueError("Missing JPEG frame")
            count = data[position + 2]
            if not 1 <= count <= components or length != 6 + 2 * count:
                raise ValueError("Invalid JPEG scan")
            scanned = entropy = True
        position = end
    if limit == start + max_bytes:
        raise HTTPException(413, "Embedded preview exceeds the byte limit")
    raise ValueError("Truncated JPEG")


def embedded_jpeg(source, max_bytes, check_size):
    with source.open("rb") as stream:
        size = os.fstat(stream.fileno()).st_size
        if size > MAX_SOURCE_BYTES:
            raise HTTPException(413, "Source exceeds the byte limit")
        data = stream.read(size)
        if os.fstat(stream.fileno()).st_size > MAX_SOURCE_BYTES:
            raise HTTPException(413, "Source exceeds the byte limit")
        if len(data) != size:
            raise ValueError("Source truncated during read")
    position = 0
    best = None
    best_area = 0
    candidates = 0
    budget = {"markers": MAX_MARKERS, "headers": MAX_HEADER_BYTES, "scan": MAX_SCAN_BYTES}
    while (start := data.find(b"\xff\xd8", position)) >= 0:
        candidates += 1
        if candidates > MAX_CANDIDATES:
            raise HTTPException(413, "Embedded preview exceeds the candidate limit")
        position = start + 2
        try:
            end, (width, height) = jpeg_extent(data, start, max_bytes, check_size, budget)
        except ValueError:
            continue
        if width * height > best_area:
            best = (start, end)
            best_area = width * height
        position = end
    if best is None:
        raise ValueError("No supported embedded JPEG")
    return data[best[0] : best[1]]
