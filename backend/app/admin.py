from __future__ import annotations

import os
import threading
from pathlib import Path
from typing import Annotated, Any

from fastapi import APIRouter, File, HTTPException, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field, StrictBool, StrictInt

from desktop.update import (
    UpdateError,
    check_for_update,
    download_update,
    latest_update_transaction,
    schedule_install,
    update_capability,
)
from desktop.version import __version__

from .backup import MAX_BACKUP_BYTES, BackupError, export_backup, restore_backup
from .config import (
    get_app_data_dir,
    get_backup_dir,
    get_cache_dir,
    get_database_path,
    get_install_dir,
    get_log_dir,
    get_offline_dir,
    get_thumbnail_dir,
)
from .db import SCHEMA_VERSION, database
from .logging_config import configure_logging
from .scanner import _is_safe_directory
from .settings import (
    SYSTEM_EXCLUDED_ROOT_FOLDERS,
    SettingsError,
    get_settings,
    save_root_exclusions,
    save_settings,
    saved_root_exclusions,
    update_category_aliases,
    update_category_slots,
    update_root_settings,
)
from .update_jobs import UpdateJobBusy, UpdatePreparationManager

router = APIRouter(prefix="/api")
update_preparation = UpdatePreparationManager()


class SettingsUpdate(BaseModel):
    theme: str | None = None
    thumbnail_quality: int | None = None
    slot_order: dict[str, list[str]] | None = None
    quick_create: dict[str, str] | None = None
    custom_slots: dict[str, list[str]] | None = None
    auto_scan_on_start: bool | None = None
    auto_scan_min_interval_minutes: int | None = None
    new_item_panel_open: bool | None = None
    new_item_panel_collapsed: StrictBool | None = None
    ledger_list_collapsed: StrictBool | None = None
    ledger_page_size: StrictInt | None = None
    excluded_root_folders: list[str] | None = None


class RootExclusionsUpdate(BaseModel):
    names: list[str]


@router.get("/roots/{root_id}/excluded-folders")
def root_exclusion_options(root_id: int) -> dict[str, object]:
    """Read only one level of the registered root, without following junctions."""
    with database() as conn:
        root = conn.execute("SELECT path FROM root WHERE id=?", (root_id,)).fetchone()
        if root is None:
            raise HTTPException(status_code=404, detail="找不到指定照片根目錄")
        saved = saved_root_exclusions(conn, root_id)
        path = Path(root["path"]).expanduser()
        if not _is_safe_directory(path):
            raise HTTPException(status_code=409, detail="根目錄離線或不可安全讀取")
        try:
            entries = []
            for item in path.iterdir():
                if item.name.startswith(".") or not _is_safe_directory(item):
                    continue
                entries.append(item.name)
                if len(entries) > 3000:
                    raise HTTPException(status_code=409, detail="第一層資料夾過多，請先整理目錄")
        except OSError as exc:
            raise HTTPException(status_code=409, detail="根目錄暫時無法列出資料夾") from exc
        seen = {name.casefold() for name in entries}
        folders = [
            {
                "name": name,
                "present": True,
                "locked": name.casefold() in SYSTEM_EXCLUDED_ROOT_FOLDERS,
                "excluded": name.casefold() in SYSTEM_EXCLUDED_ROOT_FOLDERS
                or name.casefold() in {saved_name.casefold() for saved_name in saved},
            }
            for name in sorted(entries, key=str.casefold)
        ]
        for name in saved:
            if name.casefold() not in seen:
                folders.append(
                    {
                        "name": name,
                        "present": False,
                        "locked": False,
                        "excluded": True,
                    }
                )
        return {"root_id": root_id, "saved": saved, "folders": folders}


@router.put("/roots/{root_id}/excluded-folders")
def save_root_exclusion_options(root_id: int, payload: RootExclusionsUpdate) -> dict[str, object]:
    with database() as conn:
        try:
            saved = save_root_exclusions(conn, root_id, payload.names)
        except SettingsError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {"root_id": root_id, "saved": saved, "names": saved, "rescan_required": True}


class RootSettingsUpdate(BaseModel):
    label: str = Field(min_length=1, max_length=160)
    is_cloud_stream: bool


@router.get("/roots/{root_id}/excluded-folder-names")
def get_root_exclusions(root_id: int) -> dict[str, object]:
    with database() as conn:
        if conn.execute("SELECT 1 FROM root WHERE id=?", (root_id,)).fetchone() is None:
            raise HTTPException(status_code=404, detail="找不到指定的照片根目錄")
        try:
            return {"root_id": root_id, "names": saved_root_exclusions(conn, root_id)}
        except SettingsError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc


class CategorySlotsUpdate(BaseModel):
    slot_rules: list[dict] | None = None
    slots: list[str]
    confirm_unmapped: bool = False
    slot_order: list[str] | None = None
    custom_slots: list[str] | None = None


class CategoryAliasesUpdate(BaseModel):
    aliases: dict[str, str]


class UpdateVersionRequest(BaseModel):
    version: str = Field(min_length=5, max_length=40)


def _directory_size(path: Path) -> int:
    if not path.is_dir():
        return 0
    total = 0
    for child in path.rglob("*"):
        try:
            if child.is_file() and not child.is_symlink():
                total += child.stat().st_size
        except OSError:
            continue
    return total


@router.get("/app-info")
def app_info() -> dict[str, object]:
    log_path = configure_logging()
    updater = update_capability()
    return {
        "version": __version__,
        "schema_version": SCHEMA_VERSION,
        "install_dir": str(get_install_dir()) if get_install_dir() is not None else None,
        "data_dir": str(get_app_data_dir()),
        "database_path": str(get_database_path()),
        "cache_dir": str(get_cache_dir()),
        "thumbnail_dir": str(get_thumbnail_dir()),
        "offline_dir": str(get_offline_dir()),
        "backup_dir": str(get_backup_dir()),
        "log_dir": str(get_log_dir()),
        "log_file": str(log_path),
        "log_size_bytes": log_path.stat().st_size if log_path.is_file() else 0,
        "cache_size_bytes": _directory_size(get_cache_dir()),
        "online_update_enabled": updater["enabled"],
        "online_update_reason": updater["reason"],
        "online_update_installable": updater["installable"],
        "online_update_install_reason": updater["install_reason"],
        "online_update_repository": updater["repository"],
        "last_update": latest_update_transaction(),
    }


@router.get("/update/check")
def check_update() -> dict[str, object]:
    try:
        return check_for_update()
    except UpdateError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/update/download")
def download_update_package(payload: UpdateVersionRequest) -> dict[str, object]:
    try:
        return download_update(payload.version)
    except UpdateError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/update/prepare")
def prepare_update_package(payload: UpdateVersionRequest) -> dict[str, object]:
    try:
        return update_preparation.start(payload.version)
    except UpdateJobBusy as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except UpdateError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/update/progress")
def update_progress() -> dict[str, object]:
    return update_preparation.status()


@router.post("/update/install")
def install_update_package(payload: UpdateVersionRequest) -> dict[str, object]:
    try:
        result = schedule_install(payload.version)
    except UpdateError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    update_preparation.mark_installing(payload.version)

    # schedule_install() does not return until the independent updater has
    # completed a transaction-bound READY handshake. Only then may FireLens
    # release its EXE. The short delay is solely to flush the HTTP response.
    timer = threading.Timer(0.75, lambda: os._exit(0))
    timer.daemon = True
    timer.start()
    return result


@router.get("/settings")
def settings() -> dict[str, object]:
    with database() as conn:
        return get_settings(conn)


@router.put("/settings")
def update_settings(payload: SettingsUpdate) -> dict[str, object]:
    for key in ("ledger_list_collapsed", "ledger_page_size"):
        if key in payload.model_fields_set and getattr(payload, key) is None:
            raise HTTPException(status_code=400, detail=f"{key} 不可為 null")
    values: dict[str, Any] = {
        key: value for key, value in payload.model_dump().items() if value is not None
    }
    with database() as conn:
        try:
            return save_settings(conn, values)
        except SettingsError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.put("/roots/{root_id}/settings")
def root_settings(root_id: int, payload: RootSettingsUpdate) -> dict[str, object]:
    with database() as conn:
        try:
            return update_root_settings(
                conn,
                root_id,
                label=payload.label,
                is_cloud_stream=payload.is_cloud_stream,
            )
        except SettingsError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.put("/categories/{category_code}/slots")
def category_slot_settings(
    category_code: str,
    payload: CategorySlotsUpdate,
) -> dict[str, object]:
    with database() as conn:
        try:
            return update_category_slots(
                conn,
                category_code,
                payload.slots,
                confirm_unmapped=payload.confirm_unmapped,
                slot_order=payload.slot_order,
                custom_slots=payload.custom_slots,
                slot_rules=payload.slot_rules,
            )
        except SettingsError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.put("/categories/{category_code}/aliases")
def category_alias_settings(
    category_code: str, payload: CategoryAliasesUpdate
) -> dict[str, object]:
    with database() as conn:
        try:
            return update_category_aliases(conn, category_code, payload.aliases)
        except SettingsError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/settings/backup")
def download_backup() -> Response:
    with database() as conn:
        try:
            content, filename = export_backup(conn)
        except BackupError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
    return Response(
        content=content,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.post("/settings/restore")
async def upload_backup(file: Annotated[UploadFile, File()]) -> dict[str, object]:
    content = await file.read(MAX_BACKUP_BYTES + 1)
    if len(content) > MAX_BACKUP_BYTES:
        raise HTTPException(status_code=413, detail="備份檔不可超過 256 MB")
    with database() as conn:
        try:
            return restore_backup(conn, content)
        except BackupError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
