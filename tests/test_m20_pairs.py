import csv
import io

import pytest
from fastapi.testclient import TestClient

from backend.app.duplicates import DuplicateError, grouped, index_photos, review_pair
from backend.app.main import create_app
from backend.app.scanner import scan_root
from backend.app.storage import DuplicatePhotoConflict, import_photo
from tests.test_m19_cross_duplicates import _with_cross_equipment
from tests.test_m19_dynamic_folders import _jpeg_bytes


def test_mixed_pairs(tmp_path, monkeypatch):
    conn, rid, root, source, another = _with_cross_equipment(tmp_path)
    (source / "完成.jpg").write_bytes(_jpeg_bytes())
    scan_root(conn, rid)
    index_photos(conn, rid)
    group = grouped(conn, rid, review="mixed")["groups"][0]
    assert group["count"] == 4 and group["scope"] == "mixed"
    sha = group["sha256"]
    a = (source / "編號.jpg").relative_to(root).as_posix()
    b = (another / "前.jpg").relative_to(root).as_posix()
    c = (source / "完成.jpg").relative_to(root).as_posix()
    with pytest.raises(DuplicateError):
        review_pair(conn, rid, sha, [a, c], True)
    with pytest.raises(DuplicateError):
        review_pair(conn, rid, "f" * 64, [a, b], True)
    with pytest.raises(DuplicateError):
        review_pair(conn, rid + 1, sha, [a, b], True)
    review_pair(conn, rid, sha, [a, b], True)
    assert grouped(conn, rid, review="pending")["groups"][0]["remaining_pairs"] == 5
    with pytest.raises(DuplicatePhotoConflict):
        import_photo(
            conn,
            group["photos"][0]["item_id"],
            "完成" if group["photos"][0]["category_code"] == "extinguisher" else "中",
            "test.jpg",
            _jpeg_bytes(),
        )
    conn.close()
    monkeypatch.setenv("FIRELENS_DATA_DIR", str(tmp_path / "data"))
    url = f"/api/duplicates/{rid}"
    with TestClient(create_app()) as client:
        result = client.get(url + "?review=allowed").json()
        assert result["groups"][0]["allowed_pairs"] == [sorted([a, b])]
        assert client.get(url + "?review=allowed&offset=1").json()["groups"] == []
        response = client.get(url + "/export?review=allowed&fmt=csv")
        entries = list(csv.reader(io.StringIO(response.content.decode("utf-8-sig"))))
        assert len(entries) == 5 and {row[-2] for row in entries[1:]} == {a, b, ""}
        assert client.put(
            url + "/pair", json={"sha256": sha, "paths": [b, a], "allowed": False}
        ).is_success
        assert client.get(url + "?review=allowed").json()["total"] == 0


def test_only_one_pair_and_replacement(tmp_path):
    conn, rid, root, source, another = _with_cross_equipment(tmp_path)
    try:
        for path in [source / "藥劑.jpg", another / "中.jpg"]:
            path.write_bytes(_jpeg_bytes("purple"))
        for name in ["一.jpg", "二.jpg"]:
            (source / name).write_bytes(_jpeg_bytes("orange"))
        scan_root(conn, rid)
        index_photos(conn, rid)
        group = next(g for g in grouped(conn, rid, review="cross")["groups"] if g["count"] == 2)
        assert grouped(conn, rid, review="same")["groups"][0]["scope"] == "same"
        paths = [p["relative_path"] for p in group["photos"]]
        review_pair(conn, rid, group["sha256"], paths, True)
        scan_root(conn, rid)
        assert grouped(conn, rid, review="pending")["total"] == 2
        assert grouped(conn, rid, review="allowed")["total"] == 1
        for p in paths:
            (root / p).write_bytes(_jpeg_bytes("yellow"))
        scan_root(conn, rid)
        index_photos(conn, rid)
        assert grouped(conn, rid, review="allowed")["total"] == 0
        assert grouped(conn, rid, review="pending")["total"] == 3
    finally:
        conn.close()
