"""M19-C: read-only, incremental SHA-256 duplicate discovery per photo root."""

from __future__ import annotations

import csv
import hashlib
import io
import json
import os
import sqlite3
import stat
import threading
import time
from collections import defaultdict
from collections.abc import Callable
from pathlib import Path

from openpyxl import Workbook

from .db import database
from .scan_jobs import active_index, scan_start_lock
from .scanner import CLOUD_PLACEHOLDER_FLAGS, ScanCancelled, scan_root
from .settings import excluded_root_folders, get_setting

ALGORITHM = "sha256-1"
MAX_HASH_BYTES = 100 * 1024 * 1024
AUTO_HASH_LIMIT = 128
AUTO_BYTES_LIMIT = 64 * 1024 * 1024
AUTO_BOOTSTRAP_LIMIT = 8
AUTO_BOOTSTRAP_BYTES = 8 * 1024 * 1024
_LOCK = threading.Lock()
_JOBS: dict[int, dict] = {}


class DuplicateError(ValueError):
    pass


class DuplicateCancelled(DuplicateError):
    pass


class DuplicateIndexRequired(DuplicateError):
    pass


def _indexed_root(conn: sqlite3.Connection, root_id: int) -> Path:
    row = conn.execute("SELECT path FROM root WHERE id=?", (root_id,)).fetchone()
    if row is None:
        raise DuplicateError("找不到照片根目錄")
    return Path(row["path"])


def _root(conn: sqlite3.Connection, root_id: int) -> Path:
    root = _indexed_root(conn, root_id).expanduser()
    if not root.is_dir():
        raise DuplicateError("照片根目錄目前離線，未修改重複索引")
    return root.resolve()


def _safe_stat(root: Path, relative: str) -> tuple[Path, os.stat_result] | None:
    checked = safe_photo_stat(root, relative)
    return checked if checked and checked[1].st_size <= MAX_HASH_BYTES else None


def safe_photo_stat(root: Path, relative: str) -> tuple[Path, os.stat_result] | None:
    """Reject traversal, symlinks, reparse points, stream placeholders and unsafe files."""
    path_relative = Path(relative)
    if (
        path_relative.anchor
        or not path_relative.parts
        or any(part in ("", ".", "..") for part in path_relative.parts)
    ):
        return None
    current = root
    try:
        for part in path_relative.parts:
            current = current / part
            info = current.lstat()
            attributes = int(getattr(info, "st_file_attributes", 0) or 0)
            if stat.S_ISLNK(info.st_mode) or attributes & (CLOUD_PLACEHOLDER_FLAGS | 0x400):
                return None
        if not stat.S_ISREG(info.st_mode) or info.st_size <= 0:
            return None
        if not current.resolve().is_relative_to(root):
            return None
        return current, info
    except (OSError, ValueError):
        return None


def _hash_checked(path: Path, size: int, mtime_ns: int) -> str | None:
    digest = hashlib.sha256()
    try:
        with path.open("rb") as stream:
            for block in iter(lambda: stream.read(1024 * 1024), b""):
                digest.update(block)
        after = path.lstat()
        if after.st_size != size or after.st_mtime_ns != mtime_ns:
            return None
        if int(getattr(after, "st_file_attributes", 0) or 0) & (CLOUD_PLACEHOLDER_FLAGS | 0x400):
            return None
        return digest.hexdigest()
    except OSError:
        return None


def _photos(conn: sqlite3.Connection, root_id: int, *, pair: list[str] | None = None) -> list[dict]:
    restrict = "AND p.relative_path IN (?,?)" if pair else ""
    excluded = excluded_root_folders(conn, root_id)
    return [
        dict(row)
        for row in conn.execute(
            f"""
            SELECT p.id,p.item_id,p.relative_path,p.filename,p.slot,
                   p.size_bytes,p.mtime_ns,p.cloud_placeholder,
                   i.code,i.year,i.period,i.building,c.name AS category,c.code AS category_code,
                   f.sha256,f.size_bytes AS h_size,f.mtime_ns AS h_mtime,f.algorithm AS h_algo
            FROM photo p JOIN item i ON i.id=p.item_id
            JOIN category c ON c.id=i.category_id
            LEFT JOIN photo_fingerprint f
              ON f.root_id=i.root_id AND f.relative_path=p.relative_path
            WHERE i.root_id=? {restrict} ORDER BY p.id
            """,
            (root_id, *(pair or [])),
        )
        if str(row["relative_path"]).split("/", 1)[0].casefold() not in excluded
    ]


def _valid_cache(row: dict) -> bool:
    return (
        row["sha256"] is not None
        and row["h_size"] == row["size_bytes"]
        and row["h_mtime"] == row["mtime_ns"]
        and row["h_algo"] == ALGORITHM
        and not row["cloud_placeholder"]
    )


def _pending(rows: list[dict]) -> list[dict]:
    return [row for row in rows if not row["cloud_placeholder"] and not _valid_cache(row)]


def index_photos(
    conn: sqlite3.Connection,
    root_id: int,
    *,
    full: bool = False,
    max_new: int | None = None,
    max_bytes: int | None = None,
    cancelled: Callable[[], bool] | None = None,
    on_progress: Callable[[dict], None] | None = None,
) -> dict:
    """Never touches original photo contents or mtime; safe for re-scanning."""
    root = _root(conn, root_id)
    records = _photos(conn, root_id)
    candidates = [r for r in records if not r["cloud_placeholder"]]
    candidates_to_hash = [r for r in candidates if full or not _valid_cache(r)]
    if max_new is not None and len(candidates_to_hash) > max_new:
        raise DuplicateIndexRequired("重複圖片索引尚未建立完成；請到「重複照片」執行手動重複掃描")
    if max_bytes is not None and sum(int(r["size_bytes"]) for r in candidates_to_hash) > max_bytes:
        raise DuplicateIndexRequired("照片數量較多，請先到「重複照片」執行手動重複掃描")
    result = {
        "total": len(records),
        "done": 0,
        "analyzed": 0,
        "cached": 0,
        "skipped": 0,
        "pending": 0,
    }
    if on_progress:
        on_progress(dict(result))
    updates: list[tuple] = []
    invalid = []

    def check_cancel():
        if cancelled and cancelled():
            if updates:
                _upsert(conn, updates)
            if on_progress:
                on_progress(dict(result))
            raise DuplicateCancelled("已取消重複掃描")

    for record in records:
        check_cancel()
        skipped_before = result["skipped"]
        if record["cloud_placeholder"]:
            result["skipped"] += 1
        else:
            local = _safe_stat(root, record["relative_path"])
            if local is None:
                result["skipped"] += 1
            else:
                path, disk = local
                if disk.st_size != record["size_bytes"] or disk.st_mtime_ns != record["mtime_ns"]:
                    result["skipped"] += 1
                elif not full and _valid_cache(record):
                    result["cached"] += 1
                else:
                    sha = _hash_checked(path, disk.st_size, disk.st_mtime_ns)
                    if sha is None:
                        result["skipped"] += 1
                    else:
                        updates.append(
                            (
                                root_id,
                                record["relative_path"],
                                disk.st_size,
                                disk.st_mtime_ns,
                                ALGORITHM,
                                sha,
                            )
                        )
                        result["analyzed"] += 1
                        if len(updates) >= 32:
                            _upsert(conn, updates)
                            updates.clear()
        if result["skipped"] != skipped_before and record["sha256"]:
            invalid.append((root_id, record["relative_path"]))
        result["done"] += 1
        if on_progress and (result["done"] % 8 == 0 or result["done"] == result["total"]):
            on_progress(dict(result))
    check_cancel()
    if updates:
        _upsert(conn, updates)
    # Only prune after a fully completed scan; valid hashes are matched against
    # current photo rows and metadata, so partial/cancelled scans are safe.
    with conn:
        conn.executemany(
            "DELETE FROM photo_fingerprint WHERE root_id=? AND relative_path=?", invalid
        )
        conn.execute(
            """
            DELETE FROM photo_fingerprint WHERE root_id=?
            AND relative_path NOT IN (
                SELECT p.relative_path FROM photo p JOIN item i ON i.id=p.item_id
                WHERE i.root_id=?
            )
            """,
            (root_id, root_id),
        )
    result["pending"] = len(_pending(_photos(conn, root_id)))
    return result


def _upsert(conn: sqlite3.Connection, rows: list[tuple]) -> None:
    with conn:
        conn.executemany(
            """
            INSERT INTO photo_fingerprint(
                root_id,relative_path,size_bytes,mtime_ns,algorithm,sha256
            ) VALUES (?,?,?,?,?,?)
            ON CONFLICT(root_id,relative_path) DO UPDATE SET
                size_bytes=excluded.size_bytes,mtime_ns=excluded.mtime_ns,
                algorithm=excluded.algorithm,sha256=excluded.sha256,
                checked_at=CURRENT_TIMESTAMP
            """,
            rows,
        )


def _excluded_filter(
    conn: sqlite3.Connection, root_id: int, alias: str = "p"
) -> tuple[str, list[str]]:
    """Keep excluded top-level folders outside both completeness and match checks."""
    excluded = sorted(excluded_root_folders(conn, root_id))
    if not excluded:
        return "", []
    placeholders = ",".join("?" for _ in excluded)
    first = f"lower(substr({alias}.relative_path, 1, instr({alias}.relative_path, '/') - 1))"
    return f" AND {first} NOT IN ({placeholders})", excluded


def _missing_index_rows(
    conn: sqlite3.Connection,
    root_id: int,
    *,
    limit: int,
) -> list[dict]:
    clause, exclusions = _excluded_filter(conn, root_id)
    return [
        dict(row)
        for row in conn.execute(
            f"""
            SELECT p.relative_path,p.size_bytes,p.mtime_ns
              FROM item i JOIN photo p ON p.item_id=i.id
              LEFT JOIN photo_fingerprint f
                ON f.root_id=i.root_id AND f.relative_path=p.relative_path
             WHERE i.root_id=? AND p.cloud_placeholder=0
               AND (f.sha256 IS NULL OR f.algorithm!=?
                    OR f.size_bytes!=p.size_bytes OR f.mtime_ns!=p.mtime_ns)
               {clause}
             LIMIT ?
            """,
            (root_id, ALGORITHM, *exclusions, limit),
        )
    ]


def index_readiness(conn: sqlite3.Connection, root_id: int) -> dict:
    """Read cached completeness only; never stat, hash or open a source photo."""
    if conn.execute("SELECT 1 FROM root WHERE id=?", (root_id,)).fetchone() is None:
        raise DuplicateError("找不到指定的根目錄")
    clause, exclusions = _excluded_filter(conn, root_id)
    row = conn.execute(
        f"""
        SELECT COUNT(*) AS total,
               COALESCE(SUM(CASE WHEN p.cloud_placeholder=0
                 AND (f.sha256 IS NULL OR f.algorithm!=?
                      OR f.size_bytes!=p.size_bytes OR f.mtime_ns!=p.mtime_ns)
                 THEN 1 ELSE 0 END),0) AS pending,
               COALESCE(SUM(CASE WHEN p.cloud_placeholder!=0 THEN 1 ELSE 0 END),0)
                 AS cloud_placeholder
          FROM item i JOIN photo p ON p.item_id=i.id
          LEFT JOIN photo_fingerprint f
            ON f.root_id=i.root_id AND f.relative_path=p.relative_path
         WHERE i.root_id=? {clause}
        """,
        (ALGORITHM, root_id, *exclusions),
    ).fetchone()
    return {"root_id": root_id, **dict(row), "duplicate_scan_state": job_status(root_id)["state"]}


def _index_missing_small(
    conn: sqlite3.Connection,
    root_id: int,
    missing: list[dict],
) -> None:
    """On-demand bootstrap hashes only missing photos, never all cached files."""
    root = _root(conn, root_id)
    rows = []
    for photo in missing:
        checked = _safe_stat(root, str(photo["relative_path"]))
        if checked is None:
            raise DuplicateIndexRequired(
                "有圖片尚未同步或無法安全讀取，請到「重複照片」執行手動重複掃描"
            )
        path, info = checked
        if info.st_size != photo["size_bytes"] or info.st_mtime_ns != photo["mtime_ns"]:
            raise DuplicateIndexRequired("照片索引已變動，請先執行手動重複掃描")
        digest = _hash_checked(path, info.st_size, info.st_mtime_ns)
        if digest is None:
            raise DuplicateIndexRequired("照片讀取期間已變動，請先執行手動重複掃描")
        rows.append(
            (root_id, photo["relative_path"], info.st_size, info.st_mtime_ns, ALGORITHM, digest)
        )
    if rows:
        _upsert(conn, rows)


def index_imported_photo(
    conn: sqlite3.Connection,
    root_id: int,
    relative: str,
    expected_digest: str,
) -> None:
    """Write the verified import's fingerprint immediately; no disk-wide recheck."""
    root = _root(conn, root_id)
    photo = conn.execute(
        """SELECT p.relative_path,p.size_bytes,p.mtime_ns,p.cloud_placeholder
           FROM photo p JOIN item i ON i.id=p.item_id
           WHERE i.root_id=? AND p.relative_path=?""",
        (root_id, relative),
    ).fetchone()
    if photo is None or photo["cloud_placeholder"]:
        raise DuplicateIndexRequired("匯入後照片索引不存在或尚未同步")
    checked = _safe_stat(root, relative)
    if checked is None:
        raise DuplicateIndexRequired("匯入後檔案無法安全讀取")
    path, info = checked
    if info.st_size != photo["size_bytes"] or info.st_mtime_ns != photo["mtime_ns"]:
        raise DuplicateIndexRequired("匯入後檔案狀態已變更")
    # The installed bytes have already passed _install_new/_replace_atomic
    # and the final disk SHA-256 check in storage.import_photo.
    _upsert(conn, [(root_id, relative, info.st_size, info.st_mtime_ns, ALGORITHM, expected_digest)])


def find_duplicates(
    conn: sqlite3.Connection,
    root_id: int,
    digest: str,
    *,
    exclude_relative: str = "",
) -> list[dict]:
    """Indexed SQLite digest lookup; read ONLY genuine digest candidates."""
    root = _root(conn, root_id)
    clause, exclusions = _excluded_filter(conn, root_id)
    rows = conn.execute(
        f"""
        SELECT p.id AS photo_id,p.item_id,p.relative_path,p.filename,p.slot,
               p.size_bytes,p.mtime_ns,i.code,i.year,i.period,i.building,
               c.name AS category,c.code AS category_code
          FROM photo_fingerprint f INDEXED BY idx_photo_fingerprint_digest
          JOIN photo p INDEXED BY idx_photo_relative_path ON p.relative_path=f.relative_path
          JOIN item i ON i.id=p.item_id AND i.root_id=f.root_id
          JOIN category c ON c.id=i.category_id
         WHERE f.root_id=? AND f.sha256=? AND f.algorithm=?
           AND f.size_bytes=p.size_bytes AND f.mtime_ns=p.mtime_ns
           AND p.cloud_placeholder=0 AND p.relative_path!=?
           {clause}
         ORDER BY p.id
        """,
        (root_id, digest, ALGORITHM, exclude_relative, *exclusions),
    ).fetchall()
    results = []
    for row in rows:
        local = _safe_stat(root, str(row["relative_path"]))
        if local is None:
            raise DuplicateIndexRequired("命中照片無法安全讀取，請完成同步後再檢查")
        path, info = local
        if info.st_size != row["size_bytes"] or info.st_mtime_ns != row["mtime_ns"]:
            raise DuplicateIndexRequired("命中照片在外部被修改，請執行手動重複掃描")
        if _hash_checked(path, info.st_size, info.st_mtime_ns) != digest:
            raise DuplicateIndexRequired("照片索引與檔案內容不同，請重新執行重複掃描")
        results.append(
            {
                "photo_id": row["photo_id"],
                "item_id": row["item_id"],
                "filename": row["filename"],
                "relative_path": row["relative_path"],
                "category": row["category"],
                "category_code": row["category_code"],
                "code": row["code"],
                "year": row["year"],
                "period": row["period"],
                "building": row["building"],
                "slot": row["slot"],
                "mtime_ns": row["mtime_ns"],
            }
        )
    return results


def preflight(
    conn: sqlite3.Connection, root_id: int, digest: str, *, exclude_relative: str = ""
) -> list[dict]:
    if job_status(root_id)["state"] == "running":
        raise DuplicateIndexRequired("重複圖片索引正在建立中，請完成後再加入照片")
    # A SQLite metadata-only check replaces the old disk-wide cached file walk.
    # Bootstrap only a handful of newly seen photos; otherwise require the
    # existing explicit, cancellable duplicate scan rather than stall the paste.
    missing = _missing_index_rows(conn, root_id, limit=AUTO_BOOTSTRAP_LIMIT + 1)
    if (
        len(missing) > AUTO_BOOTSTRAP_LIMIT
        or sum(int(row["size_bytes"]) for row in missing) > AUTO_BOOTSTRAP_BYTES
    ):
        raise DuplicateIndexRequired("部分照片尚未建立指紋，請到「重複照片」執行手動重複掃描")
    if missing:
        _index_missing_small(conn, root_id, missing)
    return find_duplicates(conn, root_id, digest, exclude_relative=exclude_relative)


def _pair_prefix(root_id: int, root: Path) -> str:
    # An imported settings backup must not approve a different root with the same numeric ID.
    identity = hashlib.sha256(str(root).encode()).hexdigest()
    return f"duplicate_pair:{root_id}:{identity}:"


def comparison_folder(conn: sqlite3.Connection, item: dict, photo_id: int | None) -> Path:
    """Only open a local, indexed equipment directory. Check a destructive target on disk."""
    root_id = item["root_id"]
    root = _indexed_root(conn, root_id)
    folder = Path(item["relative_path"])
    if (
        not root.is_absolute()
        or folder.anchor
        or not folder.parts
        or ".." in folder.parts
        or folder.parts[0].casefold() in excluded_root_folders(conn, root_id)
    ):
        raise DuplicateError("設備資料夾已排除或路徑無效")
    target = root
    try:
        for part in ("", *folder.parts):
            target = target / part
            info = target.lstat()
            if not stat.S_ISDIR(info.st_mode) or getattr(info, "st_file_attributes", 0) & (
                CLOUD_PLACEHOLDER_FLAGS | 0x400
            ):
                raise DuplicateError("設備資料夾無法安全存取")
        if not target.resolve().is_relative_to(root):
            raise DuplicateError("設備資料夾超出根目錄")
    except OSError as exc:
        raise DuplicateError("設備資料夾離線或無法存取") from exc
    if photo_id is not None:
        photo = next((p for p in item["photos"] if p["id"] == photo_id), None)
        if not photo or photo["cloud_placeholder"]:
            raise DuplicateError("找不到本機照片")
        path = photo["relative_path"]
        local = safe_photo_stat(root, path)
        if (
            not local
            or local[0].parent != target
            or local[1].st_size != photo["size_bytes"]
            or local[1].st_mtime_ns != photo["mtime_ns"]
        ):
            raise DuplicateError("照片已變更或無法安全存取，請重新掃描")
        fingerprint = conn.execute(
            """SELECT sha256 FROM photo_fingerprint WHERE root_id=? AND relative_path=?
                AND algorithm=? AND size_bytes=? AND mtime_ns=?""",
            (root_id, path, ALGORITHM, photo["size_bytes"], photo["mtime_ns"]),
        ).fetchone()
        if (
            not fingerprint
            or _hash_checked(local[0], photo["size_bytes"], photo["mtime_ns"]) != fingerprint[0]
        ):
            raise DuplicateError("照片指紋不符或尚未建立，請重新執行重複掃描")
    return target


def review_pair(conn, root_id: int, sha256: str, paths: list[str], allowed: bool):
    """An exception affects only quality reporting, never preflight or import."""
    root = _root(conn, root_id)
    pair = sorted(paths)
    if len(pair) != 2 or Path(pair[0]).parent == Path(pair[1]).parent:
        raise DuplicateError("請指定不同資料夾中的兩張照片")
    value = json.dumps([sha256, *pair], ensure_ascii=False)
    key = _pair_prefix(root_id, root) + hashlib.sha256(value.encode()).hexdigest()
    if allowed:
        rows = _photos(conn, root_id, pair=pair)
        if len(rows) != 2 or rows[0]["item_id"] == rows[1]["item_id"]:
            raise DuplicateError("找不到不同資料夾的照片")
        for row in rows:
            if row["cloud_placeholder"] or not _valid_cache(row) or row["sha256"] != sha256:
                raise DuplicateError("指紋已變更，請重新掃描")
            local = _safe_stat(root, row["relative_path"])
            if (
                not local
                or local[1].st_size != row["size_bytes"]
                or local[1].st_mtime_ns != row["mtime_ns"]
                or _hash_checked(local[0], row["size_bytes"], row["mtime_ns"]) != sha256
            ):
                raise DuplicateError("照片已變更或無法安全讀取，請重新掃描")
    with conn:
        if allowed:
            conn.execute("INSERT OR IGNORE INTO setting(key,value_json) VALUES(?,?)", (key, value))
        else:
            conn.execute("DELETE FROM setting WHERE key=? AND value_json=?", (key, value))
        conn.execute(
            "INSERT INTO audit_log(action,detail_json) VALUES(?,?)",
            (
                "allow_duplicate_pair" if allowed else "revoke_duplicate_pair",
                json.dumps(
                    {"root_id": root_id, "paths": pair, "sha256": sha256}, ensure_ascii=False
                ),
            ),
        )


def grouped(
    conn: sqlite3.Connection,
    root_id: int,
    *,
    category: str = "",
    query: str = "",
    offset: int = 0,
    limit: int = 40,
    review: str = "",
    resume_sha: str = "",
) -> dict:
    """Read the indexed snapshot. Only scans and file actions access originals."""
    root = _indexed_root(conn, root_id)
    counts = index_readiness(conn, root_id)
    clause, exclusions = _excluded_filter(conn, root_id)
    by_hash: dict[str, list[dict]] = defaultdict(list)
    # Narrow to repeated fingerprints before fetching item and photo metadata.
    for row in conn.execute(
        f"""
        WITH repeated AS (
            SELECT sha256 FROM photo_fingerprint
            WHERE root_id=? AND algorithm=? GROUP BY sha256 HAVING COUNT(*)>1
        )
        SELECT f.sha256,p.id AS photo_id,p.item_id,p.filename,p.relative_path,p.slot,
               p.mtime_ns,i.code,i.year,i.period,i.building,
               c.name AS category,c.code AS category_code
          FROM repeated d
          JOIN photo_fingerprint f INDEXED BY idx_photo_fingerprint_digest
            ON f.root_id=? AND f.sha256=d.sha256
          JOIN photo p INDEXED BY idx_photo_relative_path ON p.relative_path=f.relative_path
          JOIN item i ON i.id=p.item_id AND i.root_id=f.root_id
          JOIN category c ON c.id=i.category_id
         WHERE f.algorithm=? AND f.size_bytes=p.size_bytes AND f.mtime_ns=p.mtime_ns
           AND p.cloud_placeholder=0 {clause}
         ORDER BY p.id
        """,
        (root_id, ALGORITHM, root_id, ALGORITHM, *exclusions),
    ):
        photo = dict(row)
        by_hash[photo.pop("sha256")].append(photo)
    if review not in ("", "pending", "allowed", "same", "cross", "mixed"):
        raise DuplicateError("不支援的重複圖片篩選")
    exceptions = defaultdict(list)
    for row in conn.execute(
        "SELECT value_json FROM setting WHERE key GLOB ?", (_pair_prefix(root_id, root) + "*",)
    ):
        entry = json.loads(row[0])
        if isinstance(entry, list) and len(entry) == 3 and all(isinstance(x, str) for x in entry):
            exceptions[entry[0]].append(entry[1:])
    groups = []
    for sha, photos in by_hash.items():
        if len(photos) < 2:
            continue
        if not any(
            (not category or record["category_code"] == category)
            and (not query or query.casefold() in record["code"].casefold())
            for record in photos
        ):
            continue
        devices = len({record["item_id"] for record in photos})
        scope = "same" if devices == 1 else "mixed" if devices < len(photos) else "cross"
        by_path = {photo["relative_path"]: photo for photo in photos}
        pairs = []
        for left, right in exceptions[sha]:
            if (
                left in by_path
                and right in by_path
                and by_path[left]["item_id"] != by_path[right]["item_id"]
            ):
                pairs.append([left, right])
                by_path[left].setdefault("allowed_with", []).append(right)
                by_path[right].setdefault("allowed_with", []).append(left)
        remaining = len(photos) * (len(photos) - 1) // 2 - len(pairs)
        if (review == "pending" and not remaining) or (review == "allowed" and not pairs):
            continue
        if (
            (review == "same" and devices == len(photos))
            or (review == "cross" and devices == 1)
            or (review == "mixed" and scope != "mixed")
        ):
            continue
        groups.append(
            {
                "scope": scope,
                "allowed_pairs": pairs,
                "remaining_pairs": remaining,
                "sha256": sha,
                "count": len(photos),
                "device_count": devices,
                "photos": photos,
            }
        )
    groups.sort(key=lambda g: (-g["device_count"], -g["count"], g["sha256"]))
    total = len(groups)
    if resume_sha:
        # Keep an unresolved group even if its rank changed. A removed group
        # leaves its successor at the old offset. Wrap only to find pending work.
        current = next((i for i, g in enumerate(groups) if g["sha256"] == resume_sha), None)
        start = min(offset, total) if current is None else current
        pending = [i for i, g in enumerate(groups) if g["remaining_pairs"]]
        offset = next((i for i in pending if i >= start), pending[0] if pending else total)
    return {
        "offset": offset,
        "total": total,
        "pending_groups": sum(g["remaining_pairs"] > 0 for g in groups),
        "indexed": counts["total"] - counts["pending"] - counts["cloud_placeholder"],
        "total_photos": sum(g["count"] for g in groups),
        "total_devices": len({p["item_id"] for g in groups for p in g["photos"]}),
        "pending": counts["pending"],
        "skipped": counts["cloud_placeholder"],
        "last_scan_at": get_setting(conn, f"duplicate_scan_completed:{root_id}"),
        "groups": groups[offset : offset + limit],
    }


def job_status(root_id: int) -> dict:
    with _LOCK:
        return dict(
            _JOBS.get(
                root_id,
                {
                    "state": "idle",
                    "phase": "",
                    "full": False,
                    "total": 0,
                    "done": 0,
                    "analyzed": 0,
                    "cached": 0,
                    "skipped": 0,
                    "pending": 0,
                    "error": "",
                    "started_at": None,
                },
            )
        )


def start_scan(root_id: int, *, full: bool = False) -> dict:
    from .photo_quality import job_status as quality_status

    with scan_start_lock, _LOCK:
        if quality_status(root_id)["state"] == "running":
            raise DuplicateError("照片品質掃描正在進行中，請完成後再執行重複掃描")
        index = active_index(root_id)
        if _JOBS.get(root_id, {}).get("state") == "running":
            raise DuplicateError("重複照片掃描已在進行中")
        job = {
            "state": "running",
            "phase": "queued" if index else "indexing",
            "analysis_started_at": None,
            "full": full,
            "total": 0,
            "done": 0,
            "analyzed": 0,
            "cached": 0,
            "skipped": 0,
            "pending": 0,
            "error": "",
            "cancel": False,
            "started_at": time.time(),
        }
        _JOBS[root_id] = job
    thread = threading.Thread(
        target=_run,
        args=(root_id, job, index),
        name=f"duplicates-{root_id}",
        daemon=True,
    )
    thread.start()
    return dict(job)


def cancel_scan(root_id: int) -> dict:
    with _LOCK:
        if root_id in _JOBS:
            _JOBS[root_id]["cancel"] = True
    return job_status(root_id)


def _run(root_id: int, job: dict, index=None) -> None:
    try:
        if index is not None:
            # Wait for this exact manual/startup job, without holding a DB connection.
            while not index.finished.wait(0.1):
                if job["cancel"]:
                    raise DuplicateCancelled("已取消排隊")
            if job["cancel"] or index.state == "cancelled" or index.cancel_requested:
                raise DuplicateCancelled("已取消排隊")
            if index.state != "completed":
                raise DuplicateError("照片索引更新失敗，未執行重複掃描。請檢查來源後重試。")
        with database() as conn:
            if index is None:
                scan_root(conn, root_id, cancel_check=lambda: job["cancel"])
            if job["cancel"]:
                raise DuplicateCancelled("已取消重複掃描")
            job.update(phase="hashing", analysis_started_at=time.time())

            def progress(value: dict) -> None:
                job.update(value)

            result = index_photos(
                conn,
                root_id,
                full=bool(job["full"]),
                cancelled=lambda: bool(job["cancel"]),
                on_progress=progress,
            )
            if job["cancel"]:
                raise DuplicateCancelled("已取消重複掃描")
            with conn:
                conn.execute(
                    """INSERT INTO setting(key,value_json) VALUES (?,?)
                    ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json""",
                    (f"duplicate_scan_completed:{root_id}", json.dumps(time.time())),
                )
            job.update(result)
            job["state"] = "completed"
    except (DuplicateCancelled, ScanCancelled):
        job["state"] = "cancelled"
    except Exception as exc:
        job["state"] = "error"
        job["error"] = str(exc)[:240]


def export_groups(groups: list[dict], fmt: str) -> tuple[bytes, str]:
    headings = (
        "重複群組",
        "照片編號",
        "設備類別",
        "設備編號",
        "年份",
        "月份",
        "棟別",
        "槽位",
        "檔名",
        "相對路徑",
        "SHA-256",
        "重複範圍",
        "已允許共用的相對路徑",
        "群組待確認配對數",
    )
    rows = []
    for index, group in enumerate(groups, start=1):
        for photo in group["photos"]:
            rows.append(
                (
                    index,
                    photo["photo_id"],
                    photo["category"],
                    photo["code"],
                    photo["year"],
                    photo["period"],
                    photo["building"],
                    photo["slot"] or "",
                    photo["filename"],
                    photo["relative_path"],
                    group["sha256"],
                    {
                        "same": "同資料夾",
                        "cross": "不同資料夾",
                        "mixed": "同資料夾及不同資料夾",
                    }.get(group.get("scope"), ""),
                    "、".join(photo.get("allowed_with", [])),
                    group.get("remaining_pairs", ""),
                )
            )

    def safe(value: object) -> object:
        if isinstance(value, str) and value.lstrip().startswith(("=", "+", "-", "@")):
            return "'" + value
        return value

    rows = [tuple(safe(cell) for cell in row) for row in rows]
    if fmt == "csv":
        text = io.StringIO()
        writer = csv.writer(text)
        writer.writerow(headings)
        writer.writerows(rows)
        return ("\ufeff" + text.getvalue()).encode("utf-8"), "text/csv; charset=utf-8"
    if fmt == "xlsx":
        workbook = Workbook()
        sheet = workbook.active
        sheet.title = "重複圖片"
        sheet.append(headings)
        for row in rows:
            sheet.append(row)
        output = io.BytesIO()
        workbook.save(output)
        return (
            output.getvalue(),
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
    raise DuplicateError("不支援的匯出格式")
