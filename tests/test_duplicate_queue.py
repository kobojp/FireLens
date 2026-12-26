import threading
import time
from contextlib import closing

import pytest

from backend.app import duplicates as dup
from backend.app import photo_quality as quality
from backend.app import scan_jobs as scans
from backend.app.scanner import ScanCancelled
from tests.test_m19_cross_duplicates import _with_cross_equipment


def finish(get_status, rid):
    for _ in range(250):
        state = get_status(rid)
        if state["state"] != "running":
            return state
        time.sleep(0.02)
    pytest.fail("scan did not finish")


@pytest.mark.parametrize("scenario", ["success", "cancel_queue", "cancel_index", "failure"])
def test_manual_queue(tmp_path, monkeypatch, scenario):
    conn, rid, *_ = _with_cross_equipment(tmp_path)
    conn.close()
    monkeypatch.setenv("FIRELENS_DATA_DIR", str(tmp_path / "data"))
    release = threading.Event()
    calls = []

    def index(conn, root_id, *, cancel_check):
        calls.append(root_id)
        assert release.wait(5)
        if cancel_check():
            raise ScanCancelled("cancelled")
        if scenario == "failure":
            raise OSError("failed index")

    monkeypatch.setattr(scans, "scan_root", index)
    monkeypatch.setattr(dup, "scan_root", lambda *args, **kwargs: calls.append("again"))
    scans.start_scan_job(rid)
    try:
        job = dup.start_scan(rid, full=True)
        assert job["state"] == "running" and job["phase"] == "queued" and job["full"]
        with pytest.raises(dup.DuplicateError):
            dup.start_scan(rid)
        with pytest.raises(quality.QualityError):
            quality.scan_quality(rid)
        if scenario == "cancel_queue":
            dup.cancel_scan(rid)
            assert finish(dup.job_status, rid)["state"] == "cancelled"
            assert scans.scan_job_status(rid)["state"] == "running"
        if scenario == "cancel_index":
            scans.cancel_scan_job(rid)
    finally:
        release.set()
        finish(scans.scan_job_status, rid)
        outcome = finish(dup.job_status, rid)
    assert calls == [rid]
    assert outcome["state"] == {"success": "completed", "failure": "error"}.get(
        scenario, "cancelled"
    )
    if scenario == "success":
        assert outcome["analyzed"] == outcome["total"] > 0 and outcome["analysis_started_at"]
    else:
        assert outcome["analyzed"] == 0


def test_resume_partial_and_invalid_fingerprints(tmp_path):
    conn, rid, *_ = _with_cross_equipment(tmp_path)
    with closing(conn):
        first = dup.grouped(conn, rid)
        assert first["indexed"] == 0 and first["pending"] > 1
        calls = 0

        def cancel():
            nonlocal calls
            calls += 1
            return calls > 1

        progress = []
        with pytest.raises(dup.DuplicateCancelled):
            dup.index_photos(conn, rid, cancelled=cancel, on_progress=progress.append)
        assert progress[0]["total"] == first["pending"] and progress[0]["done"] == 0
        assert progress[-1]["done"] == progress[-1]["analyzed"] == 1
        assert dup.grouped(conn, rid)["indexed"] == 1
        assert dup.index_photos(conn, rid)["cached"] == 1
        page = dup.grouped(conn, rid)
        assert page["indexed"] == first["pending"]
        assert page["pending_groups"] == 1
        with conn:
            conn.execute("UPDATE photo_fingerprint SET algorithm='expired'")
        assert dup.grouped(conn, rid)["indexed"] == 0
