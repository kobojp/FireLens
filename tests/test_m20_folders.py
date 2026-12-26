import pytest
from fastapi.testclient import TestClient

from backend.app.issues import item_issue
from backend.app.main import _item_detail, create_app
from backend.app.photo_quality import gallery
from backend.app.reconcile import build_reconciliation, import_ledger
from backend.app.scanner import scan_root
from backend.app.settings import (
    DEFAULT_RULES,
    SettingsError,
    conditional_slots,
    update_category_slots,
)
from backend.app.storage import StorageError, import_photo
from backend.app.tree import build_tree
from tests.test_m19_cross_duplicates import _with_cross_equipment
from tests.test_m19_dynamic_folders import _jpeg_bytes


@pytest.mark.parametrize(
    "note", ["失壓", "錶壞", "外觀毀損", "油漆脫落", "瓶身超過十年", "瓶身超過10年", "壓力錶故障"]
)
def test_conditions(note):
    for name in (f"中-01-02({note})", f"中-01-02（{note}）"):
        assert conditional_slots(DEFAULT_RULES, "extinguisher", name) == ("前", "中", "完成")
        assert not conditional_slots(DEFAULT_RULES, "lamp", name)
        assert not conditional_slots(DEFAULT_RULES, "extinguisher", name + "舊")
        assert not conditional_slots(DEFAULT_RULES, "extinguisher", name[:-1])


def test_external_confirmation_and_slots(tmp_path, monkeypatch):
    conn, rid, root, source, _ = _with_cross_equipment(tmp_path)
    path = source.with_name("中-01-02（失壓）")
    path.mkdir()
    for name, color in [("前", "red"), ("中", "green")]:
        (path / (name + ".jpg")).write_bytes(_jpeg_bytes(color))
    scan_root(conn, rid)
    iid = conn.execute("select id from item where code=?", (path.name,)).fetchone()[0]
    assert item_issue(conn, iid)["label_id"] is None
    assert "issue_suggestion" in str(build_tree(conn, rid))
    assert gallery(conn, rid, query="中-01-02", problem_only=False)["items"][0][
        "missing_slots"
    ] == ["完成"]
    with pytest.raises(StorageError):
        import_photo(conn, iid, "編號", "x.jpg", _jpeg_bytes("black"))
    import_photo(conn, iid, "完成", "x.jpg", _jpeg_bytes("black"))
    item = _item_detail(conn, iid)
    assert item["status"] == "complete"
    ledger = import_ledger(
        conn,
        name="驗收",
        source_type="text",
        rows=[dict(section="", device_no="中-01-02", specification="", last_replacement_date="")],
    )
    assert build_reconciliation(conn, root_id=rid, ledger_id=ledger)["complete"] == 1
    rules = [dict(label="失壓", slots=["現況", "完成"], enabled=True)]
    with pytest.raises(SettingsError):
        update_category_slots(conn, "extinguisher", ["編號", "藥劑", "完成"], slot_rules=rules)
    for invalid in [
        rules * 2,
        [dict(rules[0], slots=["a", "A"])],
        [dict(rules[0], slots=["../x"])],
    ]:
        with pytest.raises(SettingsError):
            update_category_slots(
                conn,
                "extinguisher",
                ["編號", "藥劑", "完成"],
                slot_rules=invalid,
                confirm_unmapped=True,
            )
    for enabled in [True, False]:
        rules[0]["enabled"] = enabled
        update_category_slots(
            conn, "extinguisher", ["編號", "藥劑", "完成"], slot_rules=rules, confirm_unmapped=True
        )
        detail = _item_detail(conn, iid)
        assert detail["slots"] == (["現況", "完成"] if enabled else ["編號", "藥劑", "完成"])
        assert sum(not p["slot"] for p in detail["photos"]) == 2
    conn.close()
    monkeypatch.setenv("FIRELENS_DATA_DIR", str(tmp_path / "data"))
    with TestClient(create_app()) as client:
        url = f"/api/items/{iid}/confirm-folder-issue"
        data = {"path": item["relative_path"], "previous_label_id": None}
        assert client.post(url, json=data).json()["label_name"] == "失壓"
        assert client.post(url, json=data).status_code == 409


def test_create_and_rename(tmp_path, monkeypatch):
    conn, rid, root, source, _ = _with_cross_equipment(tmp_path)
    iid = conn.execute("select id from item where code=?", (source.name,)).fetchone()[0]
    conn.close()
    original = source / "編號.jpg"
    before = original.read_bytes(), original.stat().st_mtime_ns
    monkeypatch.setenv("FIRELENS_DATA_DIR", str(tmp_path / "data"))
    with TestClient(create_app()) as client:
        payload = dict(
            root_id=rid,
            category_code="extinguisher",
            year="2026年",
            period="11月",
            building="三館",
            code="中-01-02(失壓)",
            sync_issue=True,
        )
        created = client.post("/api/items", json=payload)
        assert created.status_code == 201, created.text
        assert created.json()["slots"] == ["前", "中", "完成"]
        assert (
            client.get("/api/items/" + str(created.json()["id"]) + "/issue").json()["label_name"]
            == "失壓"
        )
        url = f"/api/items/{iid}"
        assert (
            client.post(
                url + "/rename", json=dict(new_name=payload["code"], sync_issue=True)
            ).status_code
            == 409
        )
        for name, expected in [
            ("三-07-25(錶壞)", "壓力錶故障"),
            ("三-07-25(外觀毀損)", "外觀毀損"),
            ("三-07-25", None),
        ]:
            response = client.post(url + "/rename", json=dict(new_name=name, sync_issue=True))
            assert response.status_code == 200, response.text
            assert client.get(url + "/issue").json()["label_name"] == expected
            assert client.get(url).json()["photos"][0]["slot"] == (None if expected else "編號")
            photo = source.with_name(name) / "編號.jpg"
            assert (photo.read_bytes(), photo.stat().st_mtime_ns) == before


def test_old_cached_photos_upgrade_without_scan(tmp_path):
    from backend.app.settings import upgrade_folder_indices

    conn, rid, _, source, _ = _with_cross_equipment(tmp_path)
    try:
        with conn:
            conn.execute("update item set code='中-01-02(失壓)' where code=?", (source.name,))
        before = conn.execute("select id,mtime_ns from photo where filename='編號.jpg'").fetchone()
        upgrade_folder_indices(conn)
        after = conn.execute(
            "select id,mtime_ns,slot from photo where filename='編號.jpg'"
        ).fetchone()
        assert tuple(before) == tuple(after[:2])
        assert after["slot"] is None
        count = conn.total_changes
        upgrade_folder_indices(conn)
        assert conn.total_changes == count
    finally:
        conn.close()
