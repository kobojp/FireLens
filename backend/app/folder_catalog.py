from __future__ import annotations

import hashlib
import json
import sqlite3
from pathlib import Path


def _catalog_key(conn: sqlite3.Connection, root_id: int) -> str:
    row = conn.execute("SELECT path FROM root WHERE id=?", (root_id,)).fetchone()
    if row is None:
        return f"folder_catalog:missing:{root_id}"
    digest = hashlib.sha256(str(row["path"]).encode("utf-8")).hexdigest()
    return f"folder_catalog:{digest}"


def _empty_catalog() -> dict[str, list[dict[str, str]]]:
    return {"years": [], "periods": [], "buildings": []}


def load_folder_catalog(conn: sqlite3.Connection, root_id: int) -> dict[str, list[dict[str, str]]]:
    row = conn.execute(
        "SELECT value_json FROM setting WHERE key=?",
        (_catalog_key(conn, root_id),),
    ).fetchone()
    if row is None:
        return _empty_catalog()
    try:
        decoded = json.loads(str(row["value_json"]))
    except json.JSONDecodeError:
        return _empty_catalog()
    if not isinstance(decoded, dict):
        return _empty_catalog()
    result = _empty_catalog()
    for kind in ("years", "periods", "buildings"):
        rows = decoded.get(kind, [])
        if not isinstance(rows, list):
            continue
        for entry in rows:
            if not isinstance(entry, dict):
                continue
            required = {
                "years": ("category_code", "year"),
                "periods": ("category_code", "year", "period"),
                "buildings": ("category_code", "year", "period", "building"),
            }[kind]
            clean: dict[str, str] = {}
            valid = True
            for key in required:
                value = entry.get(key)
                if not isinstance(value, str) or not value.strip():
                    valid = False
                    break
                clean[key] = value.strip()
            if valid:
                result[kind].append(clean)
    # Older building registrations implicitly created their year and period.
    # Keep these ancestors independently when the last child is removed.
    for parent, children, fields in (
        ("periods", "buildings", ("category_code", "year", "period")),
        ("years", "periods", ("category_code", "year")),
    ):
        seen = {tuple(row[key] for key in fields) for row in result[parent]}
        for row in result[children]:
            key = tuple(row[field] for field in fields)
            if key not in seen:
                seen.add(key)
                result[parent].append({field: row[field] for field in fields})
    return result


def _save_folder_catalog(
    conn: sqlite3.Connection,
    root_id: int,
    catalog: dict[str, list[dict[str, str]]],
) -> None:
    conn.execute(
        """
        INSERT INTO setting(key, value_json, updated_at)
        VALUES (?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(key) DO UPDATE SET
            value_json=excluded.value_json,
            updated_at=CURRENT_TIMESTAMP
        """,
        (
            _catalog_key(conn, root_id),
            json.dumps(catalog, ensure_ascii=False, separators=(",", ":")),
        ),
    )


def register_year(conn: sqlite3.Connection, root_id: int, category_code: str, year: str) -> None:
    catalog = load_folder_catalog(conn, root_id)
    entry = {"category_code": category_code, "year": year}
    if entry not in catalog["years"]:
        catalog["years"].append(entry)
    _save_folder_catalog(conn, root_id, catalog)


def register_period(
    conn: sqlite3.Connection,
    root_id: int,
    category_code: str,
    year: str,
    period: str,
) -> None:
    register_year(conn, root_id, category_code, year)
    catalog = load_folder_catalog(conn, root_id)
    entry = {"category_code": category_code, "year": year, "period": period}
    if entry not in catalog["periods"]:
        catalog["periods"].append(entry)
    _save_folder_catalog(conn, root_id, catalog)


def register_building(
    conn: sqlite3.Connection,
    root_id: int,
    category_code: str,
    year: str,
    period: str,
    building: str,
) -> None:
    catalog = load_folder_catalog(conn, root_id)
    period_entry = {"category_code": category_code, "year": year, "period": period}
    building_entry = {**period_entry, "building": building}
    if period_entry not in catalog["periods"]:
        catalog["periods"].append(period_entry)
    if building_entry not in catalog["buildings"]:
        catalog["buildings"].append(building_entry)
    _save_folder_catalog(conn, root_id, catalog)


def catalog_parts(entry: dict[str, str]) -> tuple[str, ...]:
    parts = [entry["year"]]
    if "period" in entry:
        parts.append(entry["period"])
    if "building" in entry:
        parts.extend(entry["building"].split(" / "))
    return tuple(parts)


def current_catalog(conn: sqlite3.Connection, root_id: int, root: Path, *, save=False):
    """Only drop confirmed missing paths. Never infer removal from an offline drive."""
    from .scanner import _is_safe_directory
    from .settings import excluded_root_folders

    catalog = load_folder_catalog(conn, root_id)
    if not _is_safe_directory(root):
        return catalog
    excluded = excluded_root_folders(conn, root_id)
    names = dict(conn.execute("SELECT code,name FROM category"))
    checked: dict[Path, bool | None] = {}

    def missing(entry):
        name = names.get(entry["category_code"])
        if not name or name.casefold() in excluded:
            return False
        path = root
        for part in (name, *catalog_parts(entry)):
            if part.startswith(".") or Path(part).name != part or ":" in part:
                return False
            path /= part
            if path not in checked:
                try:
                    path.lstat()
                    checked[path] = True if _is_safe_directory(path) else None
                except FileNotFoundError:
                    checked[path] = False
                except OSError:
                    checked[path] = None
            if checked[path] is not True:
                return checked[path] is False
        return False

    valid = {kind: [row for row in rows if not missing(row)] for kind, rows in catalog.items()}
    if valid != catalog:
        if not _is_safe_directory(root):
            return catalog
        if save:
            _save_folder_catalog(conn, root_id, valid)
    return valid
