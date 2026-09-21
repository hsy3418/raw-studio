"""Bounded server-known places for the folder chooser; no image reads."""

import os
import sys
from pathlib import Path

from fastapi import HTTPException
from pydantic import Field

from .models import StrictModel
from .sources import directory_handle, relative_parts


class BrowserPath(StrictModel):
    place_id: str = Field(strict=True, min_length=1, max_length=128)
    directory: str = Field(strict=True, max_length=4096)


class BrowserEntries(BrowserPath):
    offset: int = Field(0, strict=True, ge=0)
    limit: int = Field(48, strict=True, ge=1, le=100)


def trusted_places():
    home = Path.home().resolve()
    candidates = [("home", "Home", home), ("pictures", "Pictures", home / "Pictures")]
    if sys.platform == "darwin":
        candidates.append(("volumes", "Drives", Path("/Volumes")))
    elif sys.platform.startswith("linux"):
        candidates.extend([("media", "Drives", Path("/media")), ("mnt", "Mounts", Path("/mnt"))])
    places = []
    for identifier, name, path in candidates:
        try:
            with directory_handle(str(path)):
                places.append({"id": identifier, "name": name, "path": str(path)})
        except HTTPException:
            continue
    return places


class FolderNavigator:
    def __init__(self, registry, places_factory=trusted_places):
        self.registry = registry
        self.places_factory = places_factory

    def places(self):
        return self.places_factory()

    def get(self, place_id):
        for place in self.places():
            if place["id"] == place_id:
                return place
        raise HTTPException(404, "Folder browsing place unavailable")

    def register(self, request):
        relative_parts(request.directory, directory=True)
        return self.registry.register_confined(
            self.get(request.place_id)["path"], request.directory
        )

    def entries(self, request):
        relative_parts(request.directory, directory=True)
        place = self.get(request.place_id)
        entries, truncated, skipped = [], False, 0
        # Hidden directories are deliberately omitted; every entry consumes budget.
        with directory_handle(place["path"], request.directory) as fd, os.scandir(fd) as scan:
            for index, entry in enumerate(scan):
                if index >= 5000:
                    truncated = True
                    break
                if entry.name.startswith(".") or not entry.is_dir(follow_symlinks=False):
                    continue
                relative = "/".join(filter(None, [request.directory, entry.name]))
                try:
                    relative_parts(relative)
                except HTTPException:
                    skipped += 1
                    continue
                entries.append({"name": entry.name, "directory": relative})
        entries.sort(key=lambda entry: (entry["name"].casefold(), entry["name"]))
        return {
            "place": place,
            "directory": request.directory,
            "entries": entries[request.offset : request.offset + request.limit],
            "total": len(entries),
            "truncated": truncated,
            "skipped_unsupported_names": skipped,
        }
