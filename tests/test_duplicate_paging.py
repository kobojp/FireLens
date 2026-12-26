import hashlib
import json
from contextlib import closing

import pytest

from backend.app import cache, duplicates
from backend.app.db import connect
from tests.test_m19_cross_duplicates import _with_cross_equipment
from tests.test_m19_dynamic_folders import _jpeg_bytes


def make_library(conn, root, *, files=False):
    """975 devices, 135 pairs, 2,655 unique images in the same root."""
    root.mkdir()
    with conn:
        rid = conn.execute(
            "INSERT INTO root(label,path) VALUES ('合成分頁測試',?)", (str(root),)
        ).lastrowid
        cid = conn.execute("SELECT id FROM category WHERE code='extinguisher'").fetchone()[0]
        sample = _jpeg_bytes()
        for device in range(975):
            code = f"PG-{device:04}"
            folder = f"滅火器/2026年/11月/測試樓/{code}"
            iid = conn.execute(
                """INSERT INTO item(root_id,category_id,year,period,building,code,
                relative_path,photo_count) VALUES (?,?,'2026年','11月','測試樓',?,?,3)""",
                (rid, cid, code, folder),
            ).lastrowid
            if files:
                (root / folder).mkdir(parents=True)
            for index, slot in enumerate(("編號", "藥劑", "完成")):
                name = slot + ".jpg"
                relative = folder + "/" + name
                number = device * 3 + index
                data = sample + str(number - 135 if 135 <= number < 270 else number).encode()
                mtime = 1
                if files:
                    path = root / relative
                    path.write_bytes(data)
                    mtime = path.stat().st_mtime_ns
                conn.execute(
                    """INSERT INTO photo(item_id,filename,relative_path,extension,
                    slot,size_bytes,mtime_ns) VALUES (?,?,?,'.jpg',?,?,?)""",
                    (iid, name, relative, slot, len(data), mtime),
                )
                conn.execute(
                    """INSERT INTO photo_fingerprint(root_id,relative_path,size_bytes,
                    mtime_ns,algorithm,sha256) VALUES (?,?,?,?,?,?)""",
                    (
                        rid,
                        relative,
                        len(data),
                        mtime,
                        duplicates.ALGORITHM,
                        hashlib.sha256(data).hexdigest(),
                    ),
                )
    return rid


def test_paging_reads_index_only(db_path, tmp_path, monkeypatch):
    with closing(connect(db_path)) as conn:
        rid = make_library(conn, tmp_path / "library")

        def forbidden(*args, **kwargs):
            pytest.fail("paging must not walk the library or read source files")

        for name in ("_safe_stat", "_hash_checked", "_photos", "_root"):
            monkeypatch.setattr(duplicates, name, forbidden)
        writes = conn.total_changes
        pages = [
            duplicates.grouped(conn, rid, offset=offset, limit=20) for offset in range(0, 135, 20)
        ]
        assert [len(p["groups"]) for p in pages] == [20] * 6 + [15]
        assert all(
            p["total"] == 135 and p["total_photos"] == 270 and p["total_devices"] == 90
            for p in pages
        )
        assert len({g["sha256"] for page in pages for g in page["groups"]}) == 135
        assert duplicates.grouped(conn, rid, review="same")["total"] == 0
        filtered = duplicates.grouped(
            conn, rid, query="pg-0000", category="extinguisher", review="cross"
        )
        assert filtered["total"] == 3 and filtered["total_photos"] == 6
        assert conn.total_changes == writes


def test_pending_cloud_excluded_and_root_isolation(db_path, tmp_path):
    with closing(connect(db_path)) as conn:
        rid = make_library(conn, tmp_path / "library")
        other = make_library(conn, tmp_path / "other")
        with conn:
            conn.execute("UPDATE photo SET cloud_placeholder=1 WHERE id=1")
            conn.execute("UPDATE photo SET mtime_ns=2 WHERE id=2")
            conn.execute("UPDATE photo SET size_bytes=1 WHERE id=3")
            conn.execute(
                "UPDATE photo_fingerprint SET algorithm='old' WHERE root_id=? "
                "AND relative_path=(SELECT relative_path FROM photo WHERE id=4)",
                (rid,),
            )
        page = duplicates.grouped(conn, rid)
        assert (page["total"], page["pending"], page["skipped"]) == (131, 3, 1)
        assert duplicates.grouped(conn, other)["total"] == 135
        with conn:
            conn.execute(
                "INSERT OR REPLACE INTO setting(key,value_json) "
                "VALUES ('excluded_root_folders_by_root',?)",
                (json.dumps({str(rid): ["滅火器"]}),),
            )
        page = duplicates.grouped(conn, rid)
        assert (page["total"], page["pending"], page["skipped"]) == (0, 0, 0)
        assert duplicates.grouped(conn, other)["total"] == 135


def test_only_requested_files_checked_and_changed_source_blocked(tmp_path, monkeypatch):
    conn, rid, root, _, _ = _with_cross_equipment(tmp_path)
    monkeypatch.setenv("FIRELENS_DATA_DIR", str(tmp_path / "data"))
    with closing(conn):
        duplicates.index_photos(conn, rid)
        group = duplicates.grouped(conn, rid)["groups"][0]
        photos = group["photos"][:2]
        paths = [p["relative_path"] for p in photos]
        checked = []
        original = duplicates.safe_photo_stat

        def track(root, relative):
            checked.append(relative)
            return original(root, relative)

        monkeypatch.setattr(cache, "safe_photo_stat", track)
        monkeypatch.setattr(duplicates, "safe_photo_stat", track)
        duplicates.review_pair(conn, rid, group["sha256"], paths, True)
        assert sorted(checked) == sorted(paths)
        checked.clear()
        pid = photos[0]["photo_id"]
        thumb = cache.thumbnail_file(conn, pid)
        assert checked == paths[:1]
        writes = conn.total_changes
        assert cache.thumbnail_file(conn, pid) == thumb
        assert checked == paths[:1] and conn.total_changes == writes
        assert cache.content_file(conn, pid) == (root / paths[0], False)
        assert checked == paths[:1] * 2
        (root / paths[0]).write_bytes(b"changed")
        with pytest.raises(cache.CacheUnavailable, match="已變更"):
            cache.content_file(conn, pid)
        with pytest.raises(duplicates.DuplicateError, match="已變更"):
            duplicates.review_pair(conn, rid, group["sha256"], paths, True)
        duplicates.index_photos(conn, rid)
        page = duplicates.grouped(conn, rid)
        assert page["pending"] == 1 and page["total_photos"] == 2
        assert duplicates.grouped(conn, rid, review="allowed")["total"] == 0
