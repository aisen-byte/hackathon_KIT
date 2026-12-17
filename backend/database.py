"""Работа с SQLite: таблица reports и чтение/запись отчётов."""

import json
import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator

from backend.schemas import HistoryItem, LessonAnalysis, ReportResponse

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DATABASE_URL = "sqlite:///./lessons.db"
SQLITE_PREFIX = "sqlite:///"


def _database_path() -> str:
    """Преобразует DATABASE_URL вида sqlite:///./lessons.db в путь к файлу."""
    url = os.getenv("DATABASE_URL", DEFAULT_DATABASE_URL).strip()
    if not url.startswith(SQLITE_PREFIX):
        raise RuntimeError(
            "Поддерживается только SQLite: укажите DATABASE_URL=sqlite:///./lessons.db"
        )

    raw_path = url[len(SQLITE_PREFIX) :]
    if not raw_path or raw_path == ":memory:":
        raise RuntimeError(
            "Укажите файл базы данных в DATABASE_URL, например sqlite:///./lessons.db"
        )

    path = Path(raw_path)
    if not path.is_absolute():
        path = PROJECT_ROOT / path
    path.parent.mkdir(parents=True, exist_ok=True)
    return str(path)


@contextmanager
def _connection() -> Iterator[sqlite3.Connection]:
    conn = sqlite3.connect(_database_path(), timeout=10)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
    finally:
        conn.close()


def init_db() -> None:
    with _connection() as conn, conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS reports (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                created_at TEXT NOT NULL,
                filename TEXT NOT NULL,
                teacher_name TEXT,
                score INTEGER NOT NULL CHECK (score BETWEEN 1 AND 10),
                report_json TEXT NOT NULL
            )
            """
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_reports_created_at ON reports (created_at DESC)"
        )


def save_report(
    *,
    filename: str,
    teacher_name: str | None,
    analysis: LessonAnalysis,
    transcript: str,
) -> ReportResponse:
    created_at = (
        datetime.now(timezone.utc)
        .isoformat(timespec="seconds")
        .replace("+00:00", "Z")
    )
    payload = analysis.model_dump(mode="json")
    payload["transcript"] = transcript
    report_json = json.dumps(payload, ensure_ascii=False)

    with _connection() as conn, conn:
        cursor = conn.execute(
            """
            INSERT INTO reports (created_at, filename, teacher_name, score, report_json)
            VALUES (?, ?, ?, ?, ?)
            """,
            (
                created_at,
                filename,
                teacher_name,
                analysis.overall_score,
                report_json,
            ),
        )
        report_id = int(cursor.lastrowid)

    return ReportResponse(
        id=report_id,
        created_at=created_at,
        filename=filename,
        teacher_name=teacher_name,
        transcript=transcript,
        **analysis.model_dump(),
    )


def list_reports() -> list[HistoryItem]:
    with _connection() as conn:
        rows = conn.execute(
            """
            SELECT
                id,
                created_at,
                teacher_name,
                score,
                COALESCE(json_extract(report_json, '$.topic'), 'Тема не определена') AS topic
            FROM reports
            ORDER BY id DESC
            """
        ).fetchall()

    return [
        HistoryItem(
            id=row["id"],
            created_at=row["created_at"],
            teacher_name=row["teacher_name"],
            topic=row["topic"],
            score=row["score"],
        )
        for row in rows
    ]


def get_report(report_id: int) -> ReportResponse | None:
    with _connection() as conn:
        row = conn.execute(
            """
            SELECT id, created_at, filename, teacher_name, report_json
            FROM reports
            WHERE id = ?
            """,
            (report_id,),
        ).fetchone()

    if row is None:
        return None

    payload = json.loads(row["report_json"])
    transcript = payload.pop("transcript", "")
    return ReportResponse(
        id=row["id"],
        created_at=row["created_at"],
        filename=row["filename"],
        teacher_name=row["teacher_name"],
        transcript=transcript,
        **payload,
    )
