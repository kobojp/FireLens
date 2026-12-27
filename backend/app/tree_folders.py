"""Preview and apply same-parent changes to actual structural tree folders."""

from __future__ import annotations

import hashlib
import json
import os
import re
import sqlite3
import stat
from pathlib import Path

from .duplicates import DuplicateError, comparison_folder
from .folder_catalog import (
    _save_folder_catalog,
    catalog_parts,
    load_folder_catalog,
    register_building,
)
from .item_folders import validate_item_folder_name
from .scanner import IMAGE_EXTENSIONS, _is_cloud_placeholder_stat
from .shared_issues import record_renamed_item
from .storage import StorageConflict, StorageError
from .tree import build_tree


def _name(value: str) -> str:
    if value.startswith(".") or value in {"(未分類)", "(未分棟)"}:
        raise StorageError("無法變更隱藏或虛擬資料夾")
    return validate_item_folder_name(value)


def _check_folder(conn, root_id, relative):
    try:
        folder = comparison_folder(conn, {"root_id": root_id, "relative_path": relative}, None)
    except DuplicateError as exc:
        raise StorageError(str(exc)) from exc
    pending = conn.execute(
        "SELECT item_relative_path FROM offline_import_queue "
        "WHERE root_id=? AND state IN ('pending','error')",
        (root_id,),
    )
    if any(r[0] == relative or r[0].startswith(relative + "/") for r in pending):
        raise StorageConflict("範圍內仍有離線匯入工作，請先同步")
    return folder


def _stat(path):
    info = path.lstat()
    if (
        _is_cloud_placeholder_stat(info)
        or getattr(info, "st_file_attributes", 0) & 0x400
        or stat.S_ISLNK(info.st_mode)
    ):
        raise StorageConflict("範圍內含連結或雲端未下載項目，無法安全操作")
    return info


def _protect_branch(conn, item):
    # A misplaced image can make the scanner index a structural directory as an item.
    path = Path(item["relative_path"])
    parts = path.parts
    catalog = load_folder_catalog(conn, item["root_id"])
    if (
        parts[0] != item["category_name"]
        or item["building"] == "(未分棟)"
        or (re.fullmatch(r"\d{4}年", parts[1]) and len(parts) <= 4)
        or any(
            entry["category_code"] == item["category_code"]
            and Path(*catalog_parts(entry)).is_relative_to(Path(*parts[1:]))
            for entries in catalog.values()
            for entry in entries
        )
    ):
        raise StorageConflict("年份、月份、棟別或層級不明的資料夾只能在完全空白時刪除")


def check_device(conn, item, *, deleting, moving=False):
    relative = item["relative_path"]
    if len(Path(relative).parts) < 2 or Path(relative).name != item["code"]:
        raise StorageConflict("不可操作根目錄、類別或路徑不符的設備")
    folder = _check_folder(conn, item["root_id"], relative)
    known = {p["filename"]: p for p in item["photos"]}
    files = []
    system_files = []
    for path in sorted(folder.iterdir()):
        info = _stat(path)
        if not stat.S_ISREG(info.st_mode):
            raise StorageConflict(f"設備含子資料夾或特殊檔案「{path.name}」，請先移出後再試")
        photo = known.pop(path.name, None)
        if photo is None:
            if moving and path.suffix.lower() in IMAGE_EXTENSIONS:
                raise StorageConflict("設備內有尚未納入索引的照片，請重新掃描後再移動")
            if not deleting:
                continue
            if path.name.lower() != "desktop.ini":
                hint = (
                    "請重新掃描後再確認"
                    if path.suffix.lower() in IMAGE_EXTENSIONS
                    else "請先在檔案總管確認並移出該檔案"
                )
                raise StorageConflict(f"設備內有未列出的檔案「{path.name}」，{hint}")
            system_files.append(path.name)
        elif (
            photo["cloud_placeholder"]
            or path.suffix.lower() not in IMAGE_EXTENSIONS
            or photo["relative_path"] != relative + "/" + path.name
            or (info.st_size, info.st_mtime_ns) != (photo["size_bytes"], photo["mtime_ns"])
        ):
            raise StorageConflict("設備照片已變更或未下載，請先重新掃描")
        if deleting:
            if getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_READONLY:
                raise StorageConflict(f"「{path.name}」是唯讀檔案，請先確認權限")
            files.append(
                {
                    "filename": path.name,
                    "size_bytes": info.st_size,
                    "mtime_ns": info.st_mtime_ns,
                    "inode": info.st_ino,
                }
            )
    if known:
        raise StorageConflict("照片清單已變更，請先重新掃描")
    if not deleting:
        return None
    if files:
        _protect_branch(conn, item)
    info = _stat(folder)
    snapshot = [item["revision"], str(folder), info.st_ino, info.st_mtime_ns, files]
    return {
        "revision": hashlib.sha256(json.dumps(snapshot).encode()).hexdigest(),
        "system_files": system_files,
        "files": files,
    }


def _snapshot(folder: Path, deleting: bool):
    digest = hashlib.sha256()
    todo = [folder]
    files = 0
    while todo:
        path = todo.pop()
        info = _stat(path)
        digest.update(json.dumps([str(path), info.st_ino, info.st_mtime_ns, info.st_size]).encode())
        if stat.S_ISDIR(info.st_mode):
            children = sorted(path.iterdir())
            if deleting and children:
                raise StorageConflict(
                    f"只能刪除空資料夾，裡面還有「{children[0].name}」等 {len(children)} 個項目。"
                    "請先清空所有內容，包含隱藏檔。"
                )
            todo.extend(children)
        elif stat.S_ISREG(info.st_mode):
            files += 1
        else:
            raise StorageConflict("範圍內含特殊檔案，無法安全操作")
    return digest.hexdigest(), files


def _move_index(conn, root_id, old, new, items, depth, value):
    prefix = old + "/"
    for row in items:
        building = row["building"]
        if depth == 4:
            nested = Path(row["relative_path"][len(old) + 1 :]).parts[:-1]
            building = " / ".join([value, *nested])
        elif depth == 5:
            building = value
        conn.execute(
            """UPDATE item SET relative_path=?,year=?,period=?,building=? WHERE id=?""",
            (
                new + row["relative_path"][len(old) :],
                value if depth == 2 else row["year"],
                value if depth == 3 else row["period"],
                building,
                row["id"],
            ),
        )
    conn.execute(
        """UPDATE photo SET relative_path=? || substr(relative_path,?),thumbnail_path=NULL
                  WHERE item_id IN (SELECT id FROM item WHERE root_id=?)
                  AND substr(relative_path,1,?)=?""",
        (new, len(old) + 1, root_id, len(prefix), prefix),
    )
    for table, column in (
        ("item_issue", "item_relative_path"),
        ("photo_quality", "relative_path"),
        ("photo_fingerprint", "relative_path"),
        ("slot_transfer_log", "item_relative_path"),
    ):
        if depth == 5 and column == "item_relative_path":
            conn.execute(
                f"UPDATE {table} SET {column}=? WHERE root_id=? AND {column}=?",
                (new, root_id, old),
            )
            continue
        conn.execute(
            f"""UPDATE {table} SET {column}=? || substr({column},?)
                      WHERE root_id=? AND substr({column},1,?)=?""",
            (new, len(old) + 1, root_id, len(prefix), prefix),
        )


def move_device(conn, item, building, preview_revision, year=None, period=None):
    """Resolve a complete tree destination within the source category."""
    root_id = item["root_id"]
    category = item["category_code"]
    if (year is None) != (period is None):
        raise StorageConflict("請同時選擇年份與月份或批次")
    if year is None:
        year, period = item["year"], item["period"]
    code = _name(item["code"])
    old = item["relative_path"]
    prefix = [_name(item["category_name"]), _name(item["year"]), _name(item["period"])]
    original = [_name(part) for part in item["building"].split(" / ")]
    if old != "/".join([*prefix, *original, code]):
        raise StorageConflict("設備路徑與資料樹不符，請重新掃描")
    if (year, period, building) == (item["year"], item["period"], item["building"]):
        raise StorageConflict("目的地與目前位置相同")
    prefix = [prefix[0], _name(year), _name(period)]
    nodes = build_tree(conn, root_id)
    for key in (category, year, period, building):
        branch = next((node for node in nodes if node["key"] == key), None)
        if branch is None:
            raise StorageConflict("找不到指定年份、月份或批次下的棟別，請重新整理資料樹")
        nodes = branch["children"]
    parent = "/".join([*prefix, *(_name(part) for part in building.split(" / "))])
    new = parent + "/" + code
    source = _check_folder(conn, root_id, old)
    destination = _check_folder(conn, root_id, parent)
    target = destination / code
    if destination == source.parent or destination.is_relative_to(source):
        raise StorageConflict("目的棟別與設備路徑衝突")
    if any(p.name.casefold() == code.casefold() for p in destination.iterdir()):
        raise StorageConflict("目的棟別已有同名檔案或設備，無法合併或覆蓋")
    if conn.execute(
        """SELECT 1 FROM item WHERE root_id=? AND
           (relative_path IN (?,?) OR substr(relative_path,1,?)=? OR substr(relative_path,1,?)=?)
           UNION ALL SELECT 1 FROM item_issue WHERE root_id=? AND item_relative_path=?""",
        (root_id, parent, new, len(new) + 1, new + "/", len(old) + 1, old + "/", root_id, new),
    ).fetchone():
        raise StorageConflict("來源或目的地有衝突的設備或異常紀錄，請先核對")
    _protect_branch(conn, item)
    check_device(conn, item, deleting=False, moving=True)
    snapshot, files = _snapshot(source, False)
    dest_info = _stat(destination)
    summary = {"source": old, "target": new, "photos": len(item["photos"]), "files": files}
    token = hashlib.sha256(
        json.dumps(
            [
                item["revision"],
                summary,
                snapshot,
                dest_info.st_dev,
                dest_info.st_ino,
                dest_info.st_mtime_ns,
            ]
        ).encode()
    ).hexdigest()
    if preview_revision is None:
        return {**summary, "revision": token}
    if preview_revision != token:
        raise StorageConflict("預覽後資料夾已變更，請重新預覽")

    moved = False
    try:
        with conn:
            # Windows rename is same-volume and fails if the target already exists.
            os.rename(source, target)
            moved = True
            updated = {**item, "year": year, "period": period}
            _move_index(conn, root_id, old, new, [updated], 5, building)
            register_building(
                conn, root_id, category, item["year"], item["period"], item["building"]
            )
            register_building(conn, root_id, category, year, period, building)
            conn.execute(
                "INSERT INTO audit_log(action,source_path,target_path,detail_json) VALUES(?,?,?,?)",
                (
                    "move_item_folder",
                    old,
                    new,
                    json.dumps({"item_id": item["id"], **summary}, ensure_ascii=False),
                ),
            )
    except (sqlite3.Error, OSError) as exc:
        if moved:
            try:
                os.rename(target, source)
            except OSError as rollback:
                raise StorageError(
                    "設備移動後無法回復，請停止操作並核對來源與目的資料夾"
                ) from rollback
        raise StorageConflict("無法移動設備，請確認權限、同名衝突與檔案占用") from exc
    return summary


def change_branch(conn, root_id, keys, new_name, revision=None):
    # Resolve the full visible ancestry. Never accept a filesystem path from the client.
    children = build_tree(conn, root_id)
    for depth, key in enumerate(keys):
        node = next((n for n in children if n["key"] == key), None)
        if not node or node["type"] != ("category", "year", "period", "building")[depth]:
            raise StorageConflict("資料樹已變更，請重新掃描")
        children = node.get("children", [])
        if depth == 0:
            category = _name(node["label"])
    parts = [_name(k) for k in keys[1:3]]
    if len(keys) == 4:
        parts.extend(_name(p) for p in keys[3].split(" / "))
    old = "/".join([category, *parts])
    folder = _check_folder(conn, root_id, old)
    deleting = new_name is None
    target = None
    new = None
    label = None
    if not deleting:
        name = _name(new_name)
        if keys[0].startswith("folder_") and len(keys) == 2 and not re.fullmatch(r"\d{4}年", name):
            raise StorageError("此類別的年份請使用四位數加年，例如 2027年")
        if any(p.name.casefold() == name.casefold() for p in folder.parent.iterdir()):
            raise StorageConflict("同層已存在同名項目，不能覆蓋")
        target = folder.with_name(name)
        new = old.rsplit("/", 1)[0] + "/" + name
        label = " / ".join([*parts[2:-1], name])
    snapshot, files = _snapshot(folder, deleting)
    prefix = old + "/"
    rows = conn.execute(
        """SELECT id,code,relative_path,year,period,building,photo_count FROM item
              WHERE root_id=? AND (relative_path=? OR substr(relative_path,1,?)=?) ORDER BY id""",
        (root_id, old, len(prefix), prefix),
    ).fetchall()
    if any(row["relative_path"] == old for row in rows):
        raise StorageConflict("此路徑也是設備，請先核對資料樹")
    if deleting and rows:
        raise StorageConflict("索引仍有設備，請先重新掃描")
    if (
        new
        and conn.execute(
            """SELECT 1 FROM item WHERE root_id=? AND
             (relative_path=? OR substr(relative_path,1,?)=?)""",
            (root_id, new, len(new) + 1, new + "/"),
        ).fetchone()
    ):
        raise StorageConflict("目標已有設備索引，請先重新掃描")
    summary = {
        "source": old,
        "target": new,
        "label": label,
        "devices": len(rows),
        "photos": sum(r["photo_count"] for r in rows),
        "files": files,
    }
    token = hashlib.sha256(
        json.dumps([root_id, keys, summary, snapshot, [tuple(r) for r in rows]]).encode()
    ).hexdigest()
    if revision is None:
        return {**summary, "revision": token}
    if token != revision:
        raise StorageConflict("預覽後資料夾已變更，請重新預覽")
    catalog = load_folder_catalog(conn, root_id)
    for entries in catalog.values():
        for entry in entries[:]:
            if entry["category_code"] != keys[0] or catalog_parts(entry)[: len(parts)] != tuple(
                parts
            ):
                continue
            if deleting:
                entries.remove(entry)
            elif len(keys) == 4:
                entry["building"] = " / ".join(
                    [*parts[2:-1], name, *catalog_parts(entry)[len(parts) :]]
                )
            else:
                entry["year" if len(keys) == 2 else "period"] = name
    changed = False
    try:
        with conn:
            if target:
                os.rename(folder, target)
            else:
                folder.rmdir()
            changed = True
            if new:
                _move_index(conn, root_id, old, new, rows, len(keys), label)
            _save_folder_catalog(conn, root_id, catalog)
            conn.execute(
                "INSERT INTO audit_log(action,source_path,target_path,detail_json) VALUES(?,?,?,?)",
                (
                    "rename_tree_folder" if new else "delete_empty_tree_folder",
                    old,
                    new,
                    json.dumps(summary, ensure_ascii=False),
                ),
            )
    except (sqlite3.Error, OSError) as exc:
        if changed:
            try:
                if target:
                    os.rename(target, folder)
                else:
                    folder.mkdir()
            except OSError as rollback:
                raise StorageError("無法回復資料夾名稱，請停止操作並檢查磁碟") from rollback
        raise StorageConflict("無法更新資料夾，請確認權限及同名衝突") from exc
    if new:
        for row in rows:
            record_renamed_item(conn, row["id"], row["relative_path"], row["code"])
    return summary
