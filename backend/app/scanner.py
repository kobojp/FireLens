from __future__ import annotations

import hashlib
import json
import os
import re
import sqlite3
import stat
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from .folder_catalog import catalog_parts, current_catalog, load_folder_catalog, register_building
from .settings import conditional_slots, custom_slots_for, excluded_root_folders, folder_rules

IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".heic", ".heif"}
CATEGORY_DIRS = {
    "滅火器": "extinguisher",
    "放置盒": "box",
    "燈具": "lamp",
}
LEGACY_BOX_RE = re.compile(r"^(新增-?\d+|編號|完成)$")
FILE_ATTRIBUTE_OFFLINE = 0x00001000
FILE_ATTRIBUTE_RECALL_ON_OPEN = 0x00040000
FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS = 0x00400000
CLOUD_PLACEHOLDER_FLAGS = (
    FILE_ATTRIBUTE_OFFLINE | FILE_ATTRIBUTE_RECALL_ON_OPEN | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS
)


@dataclass(frozen=True)
class ScanSummary:
    root_id: int
    items: int
    photos: int
    categories: dict[str, int]
    added_items: int = 0
    updated_items: int = 0
    removed_items: int = 0
    added_photos: int = 0
    updated_photos: int = 0
    removed_photos: int = 0


class ScanCancelled(RuntimeError):
    pass


def _check_cancelled(cancel_check: Callable[[], bool] | None) -> None:
    if cancel_check is not None and cancel_check():
        raise ScanCancelled("掃描已取消")


def _is_cloud_placeholder_stat(info: os.stat_result) -> bool:
    attributes = int(getattr(info, "st_file_attributes", 0) or 0)
    return bool(attributes & CLOUD_PLACEHOLDER_FLAGS)


def _is_safe_directory(path: Path) -> bool:
    try:
        info = path.stat(follow_symlinks=False)
    except OSError:
        return False
    return (
        stat.S_ISDIR(info.st_mode)
        and not path.is_symlink()
        and not _is_cloud_placeholder_stat(info)
        and not (int(getattr(info, "st_file_attributes", 0) or 0) & 0x400)
    )


def _image_metadata(path: Path) -> tuple[int, int, bool] | None:
    if path.suffix.casefold() not in IMAGE_EXTENSIONS:
        return None
    try:
        info = path.stat(follow_symlinks=False)
    except OSError:
        return None
    if not stat.S_ISREG(info.st_mode):
        return None
    return info.st_size, info.st_mtime_ns, _is_cloud_placeholder_stat(info)


def _is_image(path: Path) -> bool:
    return _image_metadata(path) is not None


_NUMBERED_RE = re.compile(r"^(?P<base>.+)-(?P<index>\d+)$")
EXTINGUISHER_ALIASES = {"編號": "編號", "藥劑": "藥劑", "有效日期": "藥劑", "完成": "完成"}
DEFAULT_SLOTS = {
    "extinguisher": ("編號", "藥劑", "完成"),
    "box": ("前", "中", "後"),
    "lamp": ("前", "中", "後"),
}


def _slot_for(
    category_code: str,
    filename: str,
    custom_slots: tuple[str, ...] = (),
    required_slots: tuple[str, ...] | None = None,
    aliases: dict[str, str] | None = None,
) -> str | None:
    stem = Path(filename).stem
    numbered = _NUMBERED_RE.match(stem)
    bases = [stem] + ([numbered.group("base")] if numbered else [])
    required = (
        required_slots
        if required_slots is not None
        else DEFAULT_SLOTS.get(category_code, ("前", "中", "後"))
    )
    mapped = {slot.casefold(): slot for slot in (*custom_slots, *required)}
    for source, target in (aliases or {}).items():
        if target in required:
            mapped[source.casefold()] = target
    if category_code == "extinguisher":
        for source, target in EXTINGUISHER_ALIASES.items():
            if target in required:
                mapped[source.casefold()] = target
    for base in bases:
        if base.casefold() in mapped:
            return mapped[base.casefold()]
    return None


def _status_for(
    category_code: str,
    filenames: list[str],
    required_slots: tuple[str, ...] | None = None,
    custom_slots: tuple[str, ...] = (),
    aliases: dict[str, str] | None = None,
) -> str:
    if not filenames:
        return "empty"
    stems = [Path(name).stem for name in filenames]
    if category_code == "box" and any(LEGACY_BOX_RE.match(stem) for stem in stems):
        return "legacy"
    required = (
        required_slots
        if required_slots is not None
        else DEFAULT_SLOTS.get(category_code, ("前", "中", "後"))
    )
    matched = {
        _slot_for(category_code, name, custom_slots, required, aliases) for name in filenames
    }
    if set(required) <= matched:
        return "complete"
    return "partial" if matched - {None} else "unknown"


def _candidate_item_dirs(period_dir: Path, structural_dirs: set[Path] | None = None) -> list[Path]:
    candidates: list[Path] = []
    structural = structural_dirs or set()
    for current, dirnames, filenames in os.walk(period_dir, followlinks=False):
        current_path = Path(current)
        dirnames[:] = [name for name in dirnames if not name.startswith(".")]
        dirnames[:] = [name for name in dirnames if _is_safe_directory(current_path / name)]
        direct_images = [
            current_path / name for name in filenames if _is_image(current_path / name)
        ]
        is_leaf = current_path != period_dir and not dirnames
        if not direct_images and current_path in structural:
            continue
        if direct_images or is_leaf:
            candidates.append(current_path)
    return candidates


def scan_root(
    conn: sqlite3.Connection,
    root_id: int,
    *,
    cancel_check: Callable[[], bool] | None = None,
) -> ScanSummary:
    root_row = conn.execute("SELECT id, path FROM root WHERE id = ?", (root_id,)).fetchone()
    if root_row is None:
        raise ValueError("找不到指定的根目錄")

    root_path = Path(root_row["path"]).expanduser()
    if not root_path.is_dir():
        raise FileNotFoundError(f"根目錄不存在或無法讀取：{root_path}")

    _check_cancelled(cancel_check)
    category_rows = {
        row["code"]: row["id"] for row in conn.execute("SELECT id, code FROM category")
    }
    item_rows: dict[str, tuple[object, ...]] = {}
    photo_rows_by_relative: dict[str, list[tuple[str, str, str, str | None, int, int, int]]] = {}
    excluded = excluded_root_folders(conn, root_id)
    discovered = dict(CATEGORY_DIRS)
    for candidate in root_path.iterdir():
        if candidate.name.startswith(".") or candidate.name.casefold() in excluded:
            continue
        if not _is_safe_directory(candidate):
            continue
        if candidate.name not in discovered:
            code = "folder_" + hashlib.sha256(candidate.name.encode("utf-8")).hexdigest()[:24]
            with conn:
                conn.execute(
                    """INSERT INTO category(code,name,slots_json,filename_aliases_json)
                       VALUES(?,?,?,?)
                       ON CONFLICT(code) DO NOTHING""",
                    (
                        code,
                        candidate.name,
                        json.dumps(["前", "中", "後"], ensure_ascii=False),
                        "{}",
                    ),
                )
            category_rows[code] = conn.execute(
                "SELECT id FROM category WHERE code=?", (code,)
            ).fetchone()["id"]
            discovered[candidate.name] = code
    counts: dict[str, int] = {code: 0 for code in discovered.values()}
    custom_by_category = {code: custom_slots_for(conn, code) for code in discovered.values()}
    rules = folder_rules(conn)
    slot_by_category = {
        str(row["code"]): tuple(json.loads(str(row["slots_json"])))
        for row in conn.execute("SELECT code, slots_json FROM category")
    }
    aliases_by_category = {
        str(row["code"]): json.loads(str(row["filename_aliases_json"]))
        for row in conn.execute("SELECT code, filename_aliases_json FROM category")
    }

    catalog = load_folder_catalog(conn, root_id)
    by_code = {code: name for name, code in discovered.items()}
    structural_dirs = {
        root_path / by_code[entry["category_code"]] / Path(*catalog_parts(entry))
        for entries in catalog.values()
        for entry in entries
        if entry["category_code"] in by_code
    }
    for category_name, category_code in discovered.items():
        _check_cancelled(cancel_check)
        if category_name.casefold() in excluded:
            continue
        category_dir = root_path / category_name
        if not _is_safe_directory(category_dir):
            continue
        category_id = category_rows[category_code]

        if category_code not in CATEGORY_DIRS.values():
            # Other root-level folders may have arbitrary nesting, unlike the
            # built-in year/month/building/device convention.
            for item_dir in _candidate_item_dirs(category_dir, structural_dirs):
                _check_cancelled(cancel_check)
                parts = item_dir.relative_to(category_dir).parts
                if not parts:
                    code_name = category_name
                    parents = ()
                else:
                    code_name = parts[-1]
                    parents = parts[:-1]
                year_name = (
                    parents[0] if parents and re.match(r"^\d{4}年$", parents[0]) else "(未分類)"
                )
                period_name = (
                    parents[1] if year_name != "(未分類)" and len(parents) > 1 else "(未分類)"
                )
                building_parts = parents[2:] if period_name != "(未分類)" else parents
                building_name = " / ".join(building_parts) if building_parts else "(未分棟)"
                relative_item = item_dir.relative_to(root_path).as_posix()
                try:
                    dir_mtime_ns = item_dir.stat(follow_symlinks=False).st_mtime_ns
                    image_paths = sorted(
                        (path for path in item_dir.iterdir() if _is_image(path)),
                        key=lambda path: path.name.casefold(),
                    )
                except OSError:
                    continue
                required = (
                    conditional_slots(rules, category_code, code_name)
                    or slot_by_category[category_code]
                )
                item_rows[relative_item] = (
                    root_id,
                    category_id,
                    year_name,
                    period_name,
                    building_name,
                    code_name,
                    relative_item,
                    _status_for(
                        category_code,
                        [path.name for path in image_paths],
                        required,
                        custom_by_category[category_code],
                        aliases_by_category[category_code],
                    ),
                    len(image_paths),
                    dir_mtime_ns,
                )
                photo_rows = []
                for path in image_paths:
                    _check_cancelled(cancel_check)
                    metadata = _image_metadata(path)
                    if metadata is None:
                        continue
                    size_bytes, mtime_ns, cloud_placeholder = metadata
                    photo_rows.append(
                        (
                            path.name,
                            path.relative_to(root_path).as_posix(),
                            path.suffix.casefold(),
                            _slot_for(
                                category_code,
                                path.name,
                                custom_by_category[category_code],
                                required,
                                aliases_by_category[category_code],
                            ),
                            size_bytes,
                            mtime_ns,
                            int(cloud_placeholder),
                        )
                    )
                photo_rows_by_relative[relative_item] = photo_rows
                counts[category_code] += 1
            continue

        for year_dir in sorted(
            (path for path in category_dir.iterdir() if path.is_dir()), key=lambda path: path.name
        ):
            _check_cancelled(cancel_check)
            if not _is_safe_directory(year_dir):
                continue
            for period_dir in sorted(
                (path for path in year_dir.iterdir() if path.is_dir()), key=lambda path: path.name
            ):
                _check_cancelled(cancel_check)
                if not _is_safe_directory(period_dir):
                    continue
                for item_dir in _candidate_item_dirs(period_dir, structural_dirs):
                    _check_cancelled(cancel_check)
                    relative_item = item_dir.relative_to(root_path).as_posix()
                    location_parts = item_dir.relative_to(period_dir).parts[:-1]
                    building = " / ".join(location_parts) if location_parts else "(未分棟)"
                    try:
                        dir_mtime_ns = item_dir.stat(follow_symlinks=False).st_mtime_ns
                    except OSError:
                        dir_mtime_ns = 0
                    image_paths = sorted(
                        (path for path in item_dir.iterdir() if _is_image(path)),
                        key=lambda path: path.name.casefold(),
                    )
                    filenames = [path.name for path in image_paths]
                    required = (
                        conditional_slots(rules, category_code, item_dir.name)
                        or slot_by_category[category_code]
                    )
                    item_rows[relative_item] = (
                        root_id,
                        category_id,
                        year_dir.name,
                        period_dir.name,
                        building,
                        item_dir.name,
                        relative_item,
                        _status_for(
                            category_code,
                            filenames,
                            required,
                            custom_by_category[category_code],
                            aliases_by_category[category_code],
                        ),
                        len(image_paths),
                        dir_mtime_ns,
                    )
                    photo_rows: list[tuple[str, str, str, str | None, int, int, int]] = []
                    for path in image_paths:
                        _check_cancelled(cancel_check)
                        metadata = _image_metadata(path)
                        if metadata is None:
                            continue
                        size_bytes, mtime_ns, cloud_placeholder = metadata
                        photo_rows.append(
                            (
                                path.name,
                                path.relative_to(root_path).as_posix(),
                                path.suffix.casefold(),
                                _slot_for(
                                    category_code,
                                    path.name,
                                    custom_by_category[category_code],
                                    required,
                                    aliases_by_category[category_code],
                                ),
                                size_bytes,
                                mtime_ns,
                                int(cloud_placeholder),
                            )
                        )
                    photo_rows_by_relative[relative_item] = photo_rows
                    counts[category_code] += 1

    _check_cancelled(cancel_check)
    existing_items = {
        str(row["relative_path"]): row
        for row in conn.execute(
            """
            SELECT id, category_id, year, period, building, code, relative_path,
                   status, photo_count, dir_mtime_ns
            FROM item WHERE root_id=?
            """,
            (root_id,),
        )
    }
    added_items = updated_items = removed_items = 0
    added_photos = updated_photos = removed_photos = 0

    # A previously known building can become a leaf when its last device disappears.
    # Remember the parent so that future scans do not invent an empty device there.
    buildings = {}
    for relative, row in existing_items.items():
        parent = Path(relative).parent
        if (
            row["building"] != "(未分棟)"
            and len(parent.parts) >= 4
            and parent.parts[0] in discovered
            and parent.parts[1:3] == (row["year"], row["period"])
            and " / ".join(parent.parts[3:]) == row["building"]
        ):
            buildings[parent.as_posix()] = row
    with conn:
        for relative in buildings.keys() & item_rows.keys():
            if photo_rows_by_relative[relative] or relative in existing_items:
                continue
            row = buildings[relative]
            register_building(
                conn,
                root_id,
                discovered[Path(relative).parts[0]],
                row["year"],
                row["period"],
                row["building"],
            )
            counts[discovered[Path(relative).parts[0]]] -= 1
            del item_rows[relative], photo_rows_by_relative[relative]
        for relative_item, row in existing_items.items():
            if relative_item in item_rows:
                continue
            _check_cancelled(cancel_check)
            removed_photos += int(
                conn.execute("SELECT COUNT(*) FROM photo WHERE item_id=?", (row["id"],)).fetchone()[
                    0
                ]
            )
            conn.execute("DELETE FROM item WHERE id=?", (row["id"],))
            removed_items += 1

        for relative_item, desired in item_rows.items():
            _check_cancelled(cancel_check)
            existing = existing_items.get(relative_item)
            photos = photo_rows_by_relative[relative_item]
            if existing is None:
                cursor = conn.execute(
                    """
                    INSERT INTO item(
                        root_id, category_id, year, period, building, code, relative_path,
                        status, photo_count, dir_mtime_ns
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    desired,
                )
                item_id = int(cursor.lastrowid)
                conn.executemany(
                    """
                    INSERT INTO photo(
                        item_id, filename, relative_path, extension, slot, size_bytes, mtime_ns,
                        cloud_placeholder
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    [(item_id, *photo) for photo in photos],
                )
                added_items += 1
                added_photos += len(photos)
                continue

            item_id = int(existing["id"])
            desired_item_values = desired[1:]
            existing_item_values = (
                existing["category_id"],
                existing["year"],
                existing["period"],
                existing["building"],
                existing["code"],
                existing["relative_path"],
                existing["status"],
                existing["photo_count"],
                existing["dir_mtime_ns"],
            )
            item_changed = desired_item_values != existing_item_values

            existing_photos = {
                str(row["relative_path"]): row
                for row in conn.execute(
                    """
                    SELECT id, filename, relative_path, extension, slot, size_bytes, mtime_ns,
                           sha256, thumbnail_path, cloud_placeholder
                    FROM photo WHERE item_id=?
                    """,
                    (item_id,),
                )
            }
            desired_photos = {photo[1]: photo for photo in photos}

            for relative_photo, photo_row in existing_photos.items():
                if relative_photo in desired_photos:
                    continue
                _check_cancelled(cancel_check)
                conn.execute("DELETE FROM photo WHERE id=?", (photo_row["id"],))
                removed_photos += 1
                item_changed = True

            for relative_photo, desired_photo in desired_photos.items():
                _check_cancelled(cancel_check)
                current_photo = existing_photos.get(relative_photo)
                if current_photo is None:
                    conn.execute(
                        """
                        INSERT INTO photo(
                            item_id, filename, relative_path, extension, slot, size_bytes, mtime_ns,
                            cloud_placeholder
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (item_id, *desired_photo),
                    )
                    added_photos += 1
                    item_changed = True
                    continue

                current_values = (
                    current_photo["filename"],
                    current_photo["relative_path"],
                    current_photo["extension"],
                    current_photo["slot"],
                    current_photo["size_bytes"],
                    current_photo["mtime_ns"],
                    current_photo["cloud_placeholder"],
                )
                if current_values == desired_photo:
                    continue
                content_changed = int(current_photo["size_bytes"]) != int(desired_photo[4]) or int(
                    current_photo["mtime_ns"]
                ) != int(desired_photo[5])
                if content_changed:
                    conn.execute(
                        """
                        UPDATE photo SET filename=?, relative_path=?, extension=?, slot=?,
                            size_bytes=?, mtime_ns=?, cloud_placeholder=?, sha256=NULL,
                            thumbnail_path=NULL
                        WHERE id=?
                        """,
                        (*desired_photo, current_photo["id"]),
                    )
                else:
                    conn.execute(
                        """
                        UPDATE photo SET filename=?, relative_path=?, extension=?, slot=?,
                            size_bytes=?, mtime_ns=?, cloud_placeholder=?
                        WHERE id=?
                        """,
                        (*desired_photo, current_photo["id"]),
                    )
                updated_photos += 1
                item_changed = True

            if item_changed:
                conn.execute(
                    """
                    UPDATE item SET category_id=?, year=?, period=?, building=?, code=?,
                        relative_path=?, status=?, photo_count=?, dir_mtime_ns=?
                    WHERE id=?
                    """,
                    (*desired_item_values, item_id),
                )
                updated_items += 1

        _check_cancelled(cancel_check)
        current_catalog(conn, root_id, root_path, save=True)
        _check_cancelled(cancel_check)
        conn.execute(
            "UPDATE root SET last_scan_at = CURRENT_TIMESTAMP WHERE id = ?",
            (root_id,),
        )

    return ScanSummary(
        root_id=root_id,
        items=len(item_rows),
        photos=sum(len(photos) for photos in photo_rows_by_relative.values()),
        categories=counts,
        added_items=added_items,
        updated_items=updated_items,
        removed_items=removed_items,
        added_photos=added_photos,
        updated_photos=updated_photos,
        removed_photos=removed_photos,
    )


def refresh_item_index(
    conn: sqlite3.Connection,
    item_id: int,
    known_sha256: dict[str, str] | None = None,
) -> None:
    row = conn.execute(
        """
        SELECT i.id, i.relative_path, r.path AS root_path, c.code AS category_code
        FROM item AS i
        JOIN root AS r ON r.id = i.root_id
        JOIN category AS c ON c.id = i.category_id
        WHERE i.id = ?
        """,
        (item_id,),
    ).fetchone()
    if row is None:
        raise ValueError("找不到指定項目")

    root_path = Path(row["root_path"]).expanduser().resolve()
    item_dir = (root_path / row["relative_path"]).resolve()
    if not item_dir.is_relative_to(root_path) or not item_dir.is_dir():
        raise FileNotFoundError("照片資料夾不存在或已離開根目錄")

    image_paths = sorted(
        (path for path in item_dir.iterdir() if _is_image(path)),
        key=lambda path: path.name.casefold(),
    )
    filenames = [path.name for path in image_paths]
    custom_slots = custom_slots_for(conn, row["category_code"])
    category = conn.execute(
        "SELECT slots_json, filename_aliases_json FROM category WHERE code=?",
        (row["category_code"],),
    ).fetchone()
    required = conditional_slots(folder_rules(conn), row["category_code"], item_dir.name) or tuple(
        json.loads(str(category["slots_json"]))
    )
    aliases = json.loads(str(category["filename_aliases_json"]))
    known = known_sha256 or {}
    photo_rows = []
    for path in image_paths:
        metadata = _image_metadata(path)
        if metadata is None:
            continue
        size_bytes, mtime_ns, cloud_placeholder = metadata
        photo_rows.append(
            (
                item_id,
                path.name,
                path.relative_to(root_path).as_posix(),
                path.suffix.casefold(),
                _slot_for(row["category_code"], path.name, custom_slots, required, aliases),
                size_bytes,
                mtime_ns,
                known.get(path.name),
                int(cloud_placeholder),
            )
        )

    with conn:
        conn.execute("DELETE FROM photo WHERE item_id = ?", (item_id,))
        conn.executemany(
            """
            INSERT INTO photo(
                item_id, filename, relative_path, extension, slot, size_bytes, mtime_ns, sha256,
                cloud_placeholder
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            photo_rows,
        )
        conn.execute(
            "UPDATE item SET status = ?, photo_count = ? WHERE id = ?",
            (
                _status_for(row["category_code"], filenames, required, custom_slots, aliases),
                len(image_paths),
                item_id,
            ),
        )
