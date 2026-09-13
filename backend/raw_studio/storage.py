import json
import os


def sync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def save_record(folder, record):
    temporary = folder / "metadata.tmp"
    try:
        with temporary.open("w", encoding="utf-8") as stream:
            json.dump(record, stream, allow_nan=False)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, folder / "metadata.json")
        sync_directory(folder)
    finally:
        temporary.unlink(missing_ok=True)


def load_record(folder):
    return json.loads((folder / "metadata.json").read_text(encoding="utf-8"))
