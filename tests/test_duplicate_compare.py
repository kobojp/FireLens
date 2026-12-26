import os
from contextlib import closing

from fastapi.testclient import TestClient

from backend.app import main
from backend.app.db import connect
from backend.app.duplicates import grouped, index_photos
from tests.test_duplicate_paging import make_library
from tests.test_m19_cross_duplicates import _with_cross_equipment
from tests.test_m19_dynamic_folders import _jpeg_bytes


def test_resume_after_review(db_path, tmp_path):
    with closing(connect(db_path)) as conn:
        rid = make_library(conn, tmp_path / "library")
        first = grouped(conn, rid, limit=1)["groups"][0]
        same = grouped(conn, rid, offset=50, limit=1, resume_sha=first["sha256"])
        assert same["offset"] == 0 and same["groups"] == [first]
        following = grouped(conn, rid, offset=20, limit=1, resume_sha="removed")
        assert following["offset"] == 20 and len(following["groups"]) == 1
        assert grouped(conn, rid, offset=135, limit=1, resume_sha="removed")["offset"] == 0


def test_compare_actions(tmp_path, monkeypatch):
    conn, rid, root, _, _ = _with_cross_equipment(tmp_path)
    index_photos(conn, rid)
    target = grouped(conn, rid)["groups"][0]["photos"][0]
    conn.close()
    monkeypatch.setenv("FIRELENS_DATA_DIR", str(tmp_path / "data"))
    folder = []
    monkeypatch.setattr(os, "startfile", folder.append, raising=False)
    item = f"/api/items/{target['item_id']}"
    photo = f"/api/photos/{target['photo_id']}"
    upload = f"{item}/slots/{target['slot']}/photos"
    path = root / target["relative_path"]
    original = path.read_bytes()
    with TestClient(main.create_app()) as client:
        rev = client.get(item).json()["revision"]
        assert client.post(item + "/open-folder", params={"revision": "old"}).status_code == 409
        assert not folder
        assert client.post(item + "/open-folder", params={"revision": rev}).is_success
        assert folder == [str(path.parent)]
        assert client.delete(photo, params={"revision": "old"}).status_code == 409
        params = {"revision": rev, "replace_photo_id": target["photo_id"]}
        with monkeypatch.context() as m:
            m.setattr(main, "scan_job_status", lambda _: {"state": "running"})
            assert client.delete(photo, params={"revision": rev}).status_code == 409
            assert (
                client.post(upload, params=params, files={"file": ("a.jpg", original)}).status_code
                == 409
            )
        assert path.read_bytes() == original
        reply = client.post(upload, params=params, files={"file": ("a.jpg", original)})
        assert reply.status_code == 409 and reply.json()["detail"]["code"] == "duplicate_photo"
        replacement = _jpeg_bytes("green")
        update = client.post(upload, params=params, files={"file": ("b.jpg", replacement)})
        assert update.is_success, update.text
        assert path.read_bytes() != original
        updated = update.json()
        assert updated["revision"] != rev
        assert (
            client.post(upload, params=params, files={"file": ("c.jpg", original)}).status_code
            == 409
        )
        new_id = next(
            p["id"] for p in updated["photos"] if p["relative_path"] == target["relative_path"]
        )
        result = client.delete(f"/api/photos/{new_id}", params={"revision": updated["revision"]})
        assert result.is_success and not path.exists(), result.text


def test_compare_rejects_changed_original(tmp_path, monkeypatch):
    conn, rid, root, _, _ = _with_cross_equipment(tmp_path)
    index_photos(conn, rid)
    target = grouped(conn, rid)["groups"][0]["photos"][0]
    conn.close()
    monkeypatch.setenv("FIRELENS_DATA_DIR", str(tmp_path / "data"))
    with TestClient(main.create_app()) as client:
        rev = client.get(f"/api/items/{target['item_id']}").json()["revision"]
        path = root / target["relative_path"]
        old = path.stat()
        changed = b"x" * old.st_size
        path.write_bytes(changed)
        os.utime(path, ns=(old.st_atime_ns, old.st_mtime_ns))
        res = client.delete(f"/api/photos/{target['photo_id']}", params={"revision": rev})
        assert res.status_code == 409 and path.read_bytes() == changed
