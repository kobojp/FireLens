from contextlib import closing

import pytest
from fastapi.testclient import TestClient

from backend.app.db import connect
from backend.app.duplicates import index_photos
from backend.app.folder_catalog import load_folder_catalog
from backend.app.main import create_app
from backend.app.scanner import ScanCancelled, scan_root
from backend.app.storage import (
    StorageError,
    create_building_folder,
    create_item_folder,
    create_year_folder,
)
from backend.app.tree import build_tree
from backend.app.tree_folders import change_branch
from tests.test_m19_cross_duplicates import _with_cross_equipment


@pytest.fixture
def library(db_path, tmp_path):
    root = tmp_path / "library"
    root.mkdir()
    with closing(connect(db_path)) as conn:
        with conn:
            conn.execute("INSERT INTO root(label,path) VALUES('測試',?)", (str(root),))
        yield conn, root


def labels(nodes):
    return [label for node in nodes for label in (node["label"], *labels(node.get("children", [])))]


def test_missing_folder_removed_on_rescan_and_restart(library, db_path):
    conn, root = library
    create_year_folder(conn, 1, "extinguisher", "2027年")
    create_building_folder(conn, 1, "extinguisher", "2027年", "1月", "中正樓")
    folder = root / "滅火器" / "2027年" / "1月" / "中正樓"
    assert labels(build_tree(conn, 1)) == ["滅火器", "2027年", "1月", "中正樓"]
    folder.rmdir()
    with pytest.raises(ScanCancelled):
        scan_root(conn, 1, cancel_check=lambda: True)
    assert load_folder_catalog(conn, 1)["buildings"]
    scan_root(conn, 1)
    assert labels(build_tree(conn, 1)) == ["滅火器", "2027年", "1月"]
    folder.parent.rmdir()
    folder.parent.parent.rmdir()
    scan_root(conn, 1)
    with closing(connect(db_path)) as again:
        assert not build_tree(again, 1)
        assert not any(load_folder_catalog(again, 1).values())


def test_missing_root_preserves_cache(library):
    conn, root = library
    create_year_folder(conn, 1, "extinguisher", "2027年")
    root.rename(root.with_name("offline"))
    with pytest.raises(FileNotFoundError):
        scan_root(conn, 1)
    assert labels(build_tree(conn, 1)) == ["滅火器", "2027年"]


def test_last_empty_item_does_not_turn_building_into_equipment(library):
    conn, root = library
    create_item_folder(conn, 1, "extinguisher", "2027年", "1月", "中正樓", "A01")
    (root / "滅火器" / "2027年" / "1月" / "中正樓" / "A01").rmdir()
    scan_root(conn, 1)
    assert not conn.execute("SELECT * FROM item").fetchall()
    assert labels(build_tree(conn, 1)) == ["滅火器", "2027年", "1月", "中正樓"]


@pytest.fixture
def api_library(tmp_path, monkeypatch):
    conn, rid, root, source, _ = _with_cross_equipment(tmp_path)
    monkeypatch.setenv("FIRELENS_DATA_DIR", str(tmp_path / "data"))
    with closing(conn), TestClient(create_app()) as client:
        yield client, conn, root, source


def test_parent_changes_keep_device_and_photo(api_library):
    client, conn, root, source = api_library
    keys = ["extinguisher", "2026年", "11月", "三館"]
    folder = source.parent
    photo = source / "編號.jpg"
    data = photo.read_bytes()
    index_photos(conn, 1)
    item = conn.execute("SELECT id FROM item WHERE code='三-07-25'").fetchone()[0]
    with conn:
        conn.execute("INSERT INTO issue_label(name) VALUES('測試異常')")
        conn.execute(
            """INSERT INTO item_issue(root_id,item_relative_path,category_code,device_code,label_id)
                      SELECT root_id,relative_path,'extinguisher',code,
                          (SELECT id FROM issue_label WHERE name='測試異常')
                      FROM item WHERE id=?""",
            (item,),
        )
    for i, name in [(3, "新館"), (2, "冬季"), (1, "2027年")]:
        body = {"keys": keys[: i + 1], "new_name": name}
        url = "/api/roots/1/tree/folder"
        preview = client.post(url, json=body)
        assert preview.status_code == 200, preview.text
        assert preview.json()["devices"] == preview.json()["photos"] == 1
        assert folder.is_dir()
        body["revision"] = preview.json()["revision"]
        result = client.post(url, json=body)
        assert result.status_code == 200, result.text
        keys[i] = name
        folder = root / "滅火器" / keys[1] / keys[2] / keys[3]
        assert (folder / "三-07-25" / "編號.jpg").read_bytes() == data
        assert client.post(url, json=body).status_code == 409
        scan_root(conn, 1)
        obj = client.get(f"/api/items/{item}").json()
        assert obj["building"] == keys[3] and obj["period"] == keys[2] and obj["year"] == keys[1]
        assert (
            obj["relative_path"]
            == conn.execute("SELECT item_relative_path FROM item_issue").fetchone()[0]
        )
        assert conn.execute(
            "SELECT 1 FROM photo_fingerprint WHERE relative_path=?",
            (obj["photos"][0]["relative_path"],),
        ).fetchone()
    assert (
        conn.execute("SELECT COUNT(*) FROM audit_log WHERE action='rename_tree_folder'").fetchone()[
            0
        ]
        == 3
    )


def test_empty_only_revision_recheck_and_rollback(library):
    conn, root = library
    keys = ["extinguisher", "2027年", "1月", "中正樓"]
    create_year_folder(conn, 1, keys[0], keys[1])
    create_building_folder(conn, 1, *keys)
    folder = root / "滅火器" / "2027年" / "1月" / "中正樓"
    token = change_branch(conn, 1, keys, "新樓")["revision"]
    extra = folder / "note.txt"
    extra.write_text("keep")
    with pytest.raises(StorageError, match="預覽後"):
        change_branch(conn, 1, keys, "新樓", token)
    with pytest.raises(StorageError, match="空資料夾"):
        change_branch(conn, 1, keys, None)
    extra.unlink()
    conn.execute("""CREATE TRIGGER fail_audit BEFORE INSERT ON audit_log
                     BEGIN SELECT RAISE(ABORT,'test'); END""")
    token = change_branch(conn, 1, keys, "新樓")["revision"]
    with pytest.raises(StorageError):
        change_branch(conn, 1, keys, "新樓", token)
    assert folder.is_dir() and "中正樓" in labels(build_tree(conn, 1))
    conn.execute("DROP TRIGGER fail_audit")
    for key in ["中正樓", "1月", "2027年"]:
        token = change_branch(conn, 1, keys, None)["revision"]
        change_branch(conn, 1, keys, None, token)
        assert key not in labels(build_tree(conn, 1))
        keys.pop()
    assert (root / "滅火器").is_dir()


def test_branch_guards(api_library, monkeypatch):
    client, conn, root, source = api_library
    keys = ["extinguisher", "2026年", "11月", "三館"]
    (source.parent.parent / "同名").mkdir()
    url = "/api/roots/1/tree/folder"
    for name in ["..", "X/Y", "CON", ".hidden", "同名", None]:
        assert client.post(url, json={"keys": keys, "new_name": name}).status_code == 409
    for path in [keys[:1], keys + ["foo"], ["extinguisher", ".."], ["extinguisher", "(未分類)"]]:
        assert client.post(url, json={"keys": path, "new_name": "新樓"}).status_code in (409, 422)
    monkeypatch.setattr("backend.app.main.duplicate_job_status", lambda _: {"state": "running"})
    assert client.post(url, json={"keys": keys, "new_name": "新樓"}).status_code == 409
    assert source.is_dir()


def test_device_confirmation_stale_and_unlisted_files(api_library):
    client, conn, root, source = api_library
    item = conn.execute("SELECT id FROM item WHERE code='三-07-25'").fetchone()[0]
    url = f"/api/items/{item}"
    revision = client.get(url).json()["revision"]
    assert client.delete(url, params={"revision": "expired"}).status_code == 409
    assert (
        client.post(url + "/rename", json={"new_name": "B", "revision": "expired"}).status_code
        == 409
    )
    child = source / "sub"
    child.mkdir()
    assert client.delete(url, params={"revision": revision}).status_code == 409
    child.rmdir()
    params = {"revision": revision}
    assert client.delete(url, params=params).status_code == 409
    preview = client.get(url + "/delete-preview", params=params).json()
    payload = {"name": "三-07-25", "preview_revision": preview["revision"]}
    assert client.request("DELETE", url, params=params, json=payload).status_code == 409
    payload["delete_contents"] = True
    assert client.request("DELETE", url, params=params, json=payload).status_code == 200
    assert not source.exists()
    assert "三-07-25" not in labels(build_tree(conn, 1))
    assert "三館" in labels(build_tree(conn, 1))


def test_existing_catalog_without_year_keeps_empty_parent(library):
    from backend.app.folder_catalog import _save_folder_catalog

    conn, root = library
    keys = ["extinguisher", "2027年", "1月", "中正樓"]
    create_item_folder(conn, 1, *keys, "A")
    (root / "滅火器" / "2027年" / "1月" / "中正樓" / "A").rmdir()
    scan_root(conn, 1)
    catalog = load_folder_catalog(conn, 1)
    catalog["years"] = []
    with conn:
        _save_folder_catalog(conn, 1, catalog)
    for count in [4, 3]:
        preview = change_branch(conn, 1, keys[:count], None)
        change_branch(conn, 1, keys[:count], None, preview["revision"])
    scan_root(conn, 1)
    assert labels(build_tree(conn, 1)) == ["滅火器", "2027年"]


def test_excluded_and_other_root_catalog_not_pruned(library):
    conn, root = library
    other = root.with_name("other")
    other.mkdir()
    with conn:
        conn.execute("INSERT INTO root(label,path) VALUES ('另一來源',?)", (str(other),))
    for rid in [1, 2]:
        create_year_folder(conn, rid, "extinguisher", "2027年")
    (root / "滅火器" / "2027年").rmdir()
    with conn:
        conn.execute("""INSERT OR REPLACE INTO setting(key,value_json)
                        VALUES ('excluded_root_folders_by_root','{"1":["滅火器"]}')""")
    scan_root(conn, 1)
    assert not build_tree(conn, 1)
    assert load_folder_catalog(conn, 1)["years"]
    assert labels(build_tree(conn, 2)) == ["滅火器", "2027年"]
    with pytest.raises(StorageError):
        change_branch(conn, 1, ["extinguisher", "2027年"], "2028年")


def test_pending_work_blocks_parent_changes(api_library):
    client, conn, root, source = api_library
    with conn:
        conn.execute(
            """INSERT INTO offline_import_queue
            (root_id,item_relative_path,slot,source_name,payload_name,sha256,size_bytes)
            VALUES (1,?,'完成','a.jpg','a','pending',1)""",
            (source.relative_to(root).as_posix(),),
        )
    with pytest.raises(StorageError, match="離線匯入"):
        change_branch(conn, 1, ["extinguisher", "2026年"], "2027年")


def _device_url(client, conn, code):
    item = conn.execute("SELECT id FROM item WHERE code=?", (code,)).fetchone()[0]
    url = f"/api/items/{item}"
    detail = client.get(url).json()
    return url, {"revision": detail["revision"]}


def test_hidden_ini_and_empty_equipment(api_library):
    client, conn, root, _ = api_library
    device = root / "水帶" / "2026年" / "11月更換" / "中正樓" / "測試1"
    device.mkdir(parents=True)
    ini = device / "Desktop.INI"
    ini.write_bytes(b"x" * 352)
    scan_root(conn, 1)
    url, params = _device_url(client, conn, device.name)
    assert client.get(url).json()["photos"] == []
    refused = client.delete(url, params=params)
    assert refused.status_code == 409
    assert "Desktop.INI" in refused.json()["detail"]
    preview = client.get(url + "/delete-preview", params=params).json()
    assert preview["system_files"] == ["Desktop.INI"]
    payload = {"name": device.name, "preview_revision": preview["revision"]}

    def delete(**options):
        return client.request("DELETE", url, params=params, json={**payload, **options})

    assert delete().status_code == 409
    assert delete(name="別台", delete_contents=True).status_code == 409
    assert delete(delete_contents="false").status_code == 422
    assert ini.read_bytes() == b"x" * 352
    ini.write_bytes(b"y")
    assert delete(delete_contents=True).status_code == 409
    assert ini.exists()
    payload["preview_revision"] = client.get(url + "/delete-preview", params=params).json()[
        "revision"
    ]
    assert delete(delete_contents=True).status_code == 200
    assert not device.exists() and device.parent.exists()
    empty = device.parent / "空設備"
    empty.mkdir()
    scan_root(conn, 1)
    url, params = _device_url(client, conn, empty.name)
    preview = client.get(url + "/delete-preview", params=params).json()
    payload = {"name": empty.name, "preview_revision": preview["revision"]}
    assert delete().status_code == 200
    assert not empty.exists()


def test_delete_preview_refuses_unlisted_changes_and_subfolders(api_library):
    client, conn, _, source = api_library
    url, params = _device_url(client, conn, source.name)
    ini = source / "desktop.ini"
    ini.write_bytes(b"meta")
    preview = client.get(url + "/delete-preview", params=params).json()
    payload = {
        "name": source.name,
        "delete_contents": True,
        "preview_revision": preview["revision"],
    }
    photo = source / "編號.jpg"
    original = photo.read_bytes()
    for filename in ["紀錄.txt", "新照片.jpg", ".firelens-staging.tmp"]:
        other = source / filename
        other.write_bytes(b"data")
        response = client.request("DELETE", url, params=params, json=payload)
        assert response.status_code == 409 and filename in response.json()["detail"]
        assert other.read_bytes() == b"data"
        other.unlink()
    child = source / "child"
    child.mkdir()
    assert client.request("DELETE", url, params=params, json=payload).status_code == 409
    child.rmdir()
    assert photo.read_bytes() == original and ini.read_bytes() == b"meta"
    payload["preview_revision"] = client.get(url + "/delete-preview", params=params).json()[
        "revision"
    ]
    assert client.request("DELETE", url, params=params, json=payload).status_code == 200
    assert not source.exists()


@pytest.mark.parametrize("depth", [2, 3, 4])
def test_nonempty_branch_never_accepts_delete_contents(api_library, depth):
    client, conn, root, _ = api_library
    create_building_folder(conn, 1, "extinguisher", "2028年", "1月", "測試棟")
    keys = ["extinguisher", "2028年", "1月", "測試棟"][:depth]
    branch = root.joinpath("滅火器", *keys[1:])
    for child in [branch / "1月" / "測試棟", branch / "測試棟", branch / "1月"]:
        if child.exists():
            child.rmdir()
    ini = branch / "desktop.ini"
    ini.write_bytes(b"meta")
    response = client.post(
        "/api/roots/1/tree/folder", json={"keys": keys, "new_name": None, "delete_contents": True}
    )
    assert response.status_code == 409 and "空資料夾" in response.json()["detail"]
    assert ini.exists()
    if depth == 4:
        # A misplaced photo can also make this registered building appear as an item.
        photo = branch / "前.jpg"
        photo.write_bytes(b"data")
        scan_root(conn, 1)
        url, params = _device_url(client, conn, branch.name)
        assert client.get(url + "/delete-preview", params=params).status_code == 409
        assert (
            client.request(
                "DELETE",
                url,
                params=params,
                json={"name": branch.name, "preview_revision": "x", "delete_contents": True},
            ).status_code
            == 409
        )
        assert photo.exists() and ini.exists()


def move_request(client, conn, building="新樓"):
    item_id = conn.execute("SELECT id FROM item WHERE code='三-07-25'").fetchone()[0]
    item = client.get(f"/api/items/{item_id}").json()
    return f"/api/items/{item_id}/move", {"revision": item["revision"], "building": building}, item


def test_move_equipment_keeps_ids_files_issue_and_empty_source(api_library, monkeypatch):
    client, conn, root, source = api_library
    create_building_folder(conn, 1, "extinguisher", "2026年", "11月", "新樓")
    with conn:
        conn.execute("INSERT INTO issue_label(name) VALUES('測試移動')")
        conn.execute("""INSERT INTO item_issue(
            root_id,item_relative_path,category_code,device_code,label_id)
          SELECT root_id,relative_path,'extinguisher',code,
             (SELECT id FROM issue_label WHERE name='測試移動')
          FROM item WHERE code='三-07-25'""")
    index_photos(conn, 1)
    url, body, item = move_request(client, conn)
    target = source.parent.parent / "新樓" / source.name
    photo = source / "編號.jpg"
    before = (photo.read_bytes(), photo.stat().st_mtime_ns)
    preview = client.post(url, json=body)
    assert preview.status_code == 200, preview.text
    assert preview.json()["source"] == item["relative_path"]
    assert preview.json()["target"] == target.relative_to(root).as_posix()
    assert preview.json()["photos"] == 1 and source.exists() and not target.exists()
    body["preview_revision"] = preview.json()["revision"]
    moved = client.post(url, json=body)
    assert moved.status_code == 200, moved.text
    assert not source.exists() and source.parent.is_dir()
    assert (
        target.joinpath(photo.name).read_bytes(),
        target.joinpath(photo.name).stat().st_mtime_ns,
    ) == before
    assert client.post(url, json=body).status_code == 409
    scan_root(conn, 1)
    updated = client.get(url[:-5]).json()
    assert updated["building"] == "新樓" and updated["id"] == item["id"]
    assert updated["photos"][0]["id"] == item["photos"][0]["id"]
    assert (
        conn.execute("SELECT item_relative_path FROM item_issue").fetchone()[0]
        == updated["relative_path"]
    )
    assert conn.execute(
        "SELECT 1 FROM photo_fingerprint WHERE relative_path=?",
        (updated["photos"][0]["relative_path"],),
    ).fetchone()
    assert conn.execute("SELECT 1 FROM audit_log WHERE action='move_item_folder'").fetchone()
    assert "三館" in labels(build_tree(conn, 1))
    assert not conn.execute("SELECT 1 FROM item WHERE code='三館'").fetchone()
    opened = []
    monkeypatch.setattr("os.startfile", opened.append, raising=False)
    assert (
        client.post(url[:-5] + "/open-folder", params={"revision": item["revision"]}).status_code
        == 409
    )
    assert (
        client.post(url[:-5] + "/open-folder", params={"revision": updated["revision"]}).status_code
        == 200
    )
    assert opened == [str(target)]


def test_move_only_real_buildings_and_recheck_before_rename(api_library, monkeypatch):
    client, conn, root, source = api_library
    dest = source.parent.parent / "新樓" / "燈區"
    (dest / "已有設備").mkdir(parents=True)
    scan_root(conn, 1)
    url, body, item = move_request(client, conn, "新樓 / 燈區")
    for invalid in ["三館", "(未分棟)", "新樓", "../其他", "新樓 / ..", "新樓/燈區", "未知"]:
        assert client.post(url, json={**body, "building": invalid}).status_code == 409
    assert client.post(url, json={**body, "root_id": 2}).status_code == 422
    preview = client.post(url, json=body)
    assert preview.status_code == 200, preview.text
    token = preview.json()["revision"]
    target = dest / source.name
    target.mkdir()
    assert client.post(url, json={**body, "preview_revision": token}).status_code == 409
    target.rmdir()
    (source / "新增.jpg").write_bytes(b"test")
    assert client.post(url, json={**body, "preview_revision": token}).status_code == 409
    (source / "新增.jpg").unlink()
    (source / "子目錄").mkdir()
    assert client.post(url, json=body).status_code == 409
    (source / "子目錄").rmdir()
    with monkeypatch.context() as m:
        m.setattr("backend.app.main.quality_job_status", lambda _: {"state": "running"})
        assert client.post(url, json=body).status_code == 409
    token = client.post(url, json=body).json()["revision"]
    with conn:
        conn.execute("""CREATE TRIGGER reject_move BEFORE UPDATE ON item
        BEGIN SELECT RAISE(ABORT,'rollback'); END""")
    assert client.post(url, json={**body, "preview_revision": token}).status_code == 409
    assert source.exists() and not target.exists()
    assert client.get(url[:-5]).json()["relative_path"] == item["relative_path"]
    with conn:
        conn.execute("DROP TRIGGER reject_move")
    token = client.post(url, json=body).json()["revision"]
    assert client.post(url, json={**body, "preview_revision": token}).status_code == 200
    assert target.exists() and client.get(url[:-5]).json()["building"] == "新樓 / 燈區"


@pytest.mark.parametrize("category", ["放置盒", "燈具", "水帶"])
def test_move_across_registered_buildings_in_same_batch(api_library, category):
    client, conn, root, _ = api_library
    batch = root / category / "2026年" / "11月份更換"
    source = batch / "中正樓" / "燈區" / "A-01"
    source.mkdir(parents=True)
    (source / "前.jpg").write_bytes(b"test")
    (source / "desktop.ini").write_bytes(b"system")
    (batch / "新樓" / "A-02").mkdir(parents=True)
    (batch.parent / "12月份更換" / "另一棟" / "A-03").mkdir(parents=True)
    scan_root(conn, 1)
    iid = conn.execute("SELECT id FROM item WHERE code='A-01'").fetchone()[0]
    url = f"/api/items/{iid}/move"
    item = client.get(f"/api/items/{iid}").json()
    body = {"revision": item["revision"], "building": "新樓"}
    assert client.post(url, json={**body, "building": "另一棟"}).status_code == 409
    (source / "遺漏.jpg").write_bytes(b"unindexed")
    assert client.post(url, json=body).status_code == 409
    (source / "遺漏.jpg").unlink()
    plan = client.post(url, json=body).json()
    assert plan["photos"] == 1 and plan["files"] == 2
    assert client.post(url, json={**body, "preview_revision": plan["revision"]}).status_code == 200
    scan_root(conn, 1)
    assert client.get(f"/api/items/{iid}").json()["building"] == "新樓"
    assert (batch / "新樓" / source.name / "desktop.ini").read_bytes() == b"system"
    assert "中正樓 / 燈區" in labels(build_tree(conn, 1))


def test_move_year_and_batch_round_trip(api_library):
    client, conn, root, source = api_library
    for year, period in [("2027年", "1月份更換"), ("2026年", "特別批次")]:
        create_building_folder(conn, 1, "extinguisher", year, period, "三館")
    url, body, item = move_request(client, conn, "三館")
    assert client.post(url, json={**body, "year": "2027年"}).status_code == 409
    for year, period in [("2027年", "1月份更換"), ("2026年", "特別批次"), ("2026年", "11月")]:
        data = {**body, "revision": item["revision"], "year": year, "period": period}
        plan = client.post(url, json=data)
        assert plan.status_code == 200, plan.text
        move = {**data, "preview_revision": plan.json()["revision"]}
        if year == "2027年":
            assert (
                client.post(url, json={**move, "year": "2026年", "period": "特別批次"}).status_code
                == 409
            )
        assert client.post(url, json=move).status_code == 200
        item = client.get(url[:-5]).json()
        assert (item["year"], item["period"], item["building"]) == (year, period, "三館")
        assert item["relative_path"] == plan.json()["target"]
        assert (root / item["relative_path"] / "編號.jpg").is_file()
        scan_root(conn, 1)
        assert client.get(url[:-5]).json()["relative_path"] == item["relative_path"]
    assert source.is_dir()


def test_destination_creation_blocked_during_scan(api_library, monkeypatch):
    client, _, root, _ = api_library
    monkeypatch.setattr("backend.app.main.quality_job_status", lambda _: {"state": "running"})
    data = {"root_id": 1, "category_code": "extinguisher"}
    for level, value in [("year", "2030年"), ("period", "1月份更換"), ("building", "測試棟")]:
        data[level] = value
        assert client.post("/api/folders/" + level, json=data).status_code == 409
    assert not (root / "滅火器" / "2030年").exists()
